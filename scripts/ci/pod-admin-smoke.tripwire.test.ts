/**
 * The pod admin render smoke (scripts/ci/pod-admin-smoke.mjs) must SEE the
 * 10 Dec 2026 incident: every signed-in page answered 500 with Next's empty
 * shell and no pod address (pod document 075e5210, H1). A smoke that
 * passes a broken console is worse than none, so this file runs the
 * checker against small in-process "consoles": a good one passes, and each
 * broken one (the incident, no pod address in the payload, a wrong one, a
 * sign-in bounce, an ungated page) fails with its own reason. It also pins
 * that the stub pod answers what the console's real server code reads, and
 * that CI runs the smoke where the incident would have been caught: the
 * Release gate's build and the pod admin image before it is pushed. Named
 * `*.tripwire.test.ts` so `pnpm tripwires` (CI) runs it.
 */
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";
// @ts-expect-error — plain ESM script, no declarations
import { decide } from "../ci-changes.mjs";
import {
  EMPTY_SHELL,
  EXIT,
  PAGES,
  PUBLIC_POD_URL,
  POD_URL_PROP,
  RUNTIME_CONFIG_PATH,
  SESSION_COOKIE,
  checkPage,
  formatResults,
  smokePages,
  startStubPod,
  // @ts-expect-error — plain ESM script, no declarations
} from "./pod-admin-smoke.mjs";

const REPO = join(fileURLToPath(new URL(".", import.meta.url)), "..", "..");
const APP = join(REPO, "apps/pod-admin/app");
const read = (p: string) => readFileSync(join(REPO, p), "utf8");

type Page = {
  path: string;
  signedIn: boolean;
  expect: "render" | "redirect";
  to?: string | RegExp;
};
type Reason = { code: string; text: string };
type Result = { page: Page; res: { status: number }; reasons: Reason[] };
const pages = PAGES as Page[];
const label = (p: Page) => `${p.path} ${p.signedIn ? "in" : "out"}`;

// ── fake consoles ────────────────────────────────────────────────────────────
// The GOOD console is derived from PAGES: each row gets the answer it expects.
// Each broken one changes that answer the way a real failure does.
// The pod address as Next writes the layout's prop into the RSC payload: inside
// a JS string, quotes backslash-escaped.
const flight = (podUrl: string) =>
  `<script>self.__next_f.push([1,"0:[\\"$\\",\\"$L1\\",null,{\\"podUrl\\":\\"${podUrl}\\",\\"identityId\\":null}]"])</script>`;
const goodHtml = `<!DOCTYPE html><html lang="en"><head><title>Pod Console</title></head><body class="bg-background">${flight(PUBLIC_POD_URL)}<main>ok</main></body></html>`;
// Verbatim shape of the 10 Dec 2026 answer (root layout not rendered).
const incidentHtml = `<!DOCTYPE html><html><head><meta charset="utf-8"/></head><body><div hidden=""><!--$--><!--/$--></div><script src="/_next/static/chunks/webpack.js" async=""></script></body></html>`;

type Answer = {
  status: number;
  location?: string;
  body: string;
  json?: boolean;
  cache?: string;
};
type Behaviour = (page: Page, base: string) => Answer;

const target = (p: Page) =>
  p.to instanceof RegExp ? "/home" : (p.to ?? "/home");
const goodConfig = {
  status: 200,
  json: true,
  cache: "no-store",
  body: JSON.stringify({ podUrl: PUBLIC_POD_URL }),
};
const good: Behaviour = (p, base) =>
  p.expect === "config"
    ? goodConfig
    : p.expect === "render"
      ? { status: 200, body: goodHtml }
      : // An absolute Location, as NextResponse.redirect sends it.
        { status: 307, location: new URL(target(p), base).href, body: "" };
const gatedRender = (p: Page) => p.signedIn && p.expect === "render";

const CONSOLES: Record<
  string,
  { behaviour: Behaviour; failing: (p: Page) => boolean; codes: string[] }
> = {
  // The incident: every signed-in render is a 500 with the empty shell.
  incident: {
    behaviour: (p, base) =>
      gatedRender(p) ? { status: 500, body: incidentHtml } : good(p, base),
    failing: gatedRender,
    codes: ["status", "empty-shell", "no-pod-url-prop"],
  },
  // 200, but the page came without the layout's podUrl prop.
  "no pod address in the payload": {
    behaviour: (p, base) =>
      p.expect === "render"
        ? { status: 200, body: "<html><body class='x'>ok</body></html>" }
        : good(p, base),
    failing: (p) => p.expect === "render",
    codes: ["no-pod-url-prop"],
  },
  // The prop without the pod address (POD_PUBLIC_URL not read).
  "wrong pod address": {
    behaviour: (p, base) =>
      p.expect === "render"
        ? { status: 200, body: goodHtml.replace(PUBLIC_POD_URL, "") }
        : good(p, base),
    failing: (p) => p.expect === "render",
    codes: ["wrong-pod-url"],
  },
  // The removed inline script is back.
  "inline script back": {
    behaviour: (p, base) =>
      p.expect === "render"
        ? {
            status: 200,
            body: goodHtml.replace(
              "<main>",
              "<script>window.__SYNAP_POD_ADMIN_RUNTIME__={};</script><main>"
            ),
          }
        : good(p, base),
    failing: (p) => p.expect === "render",
    codes: ["inline-script"],
  },
  // /api/runtime-config answers another address.
  "config carries another address": {
    behaviour: (p, base) =>
      p.expect === "config"
        ? { ...goodConfig, body: JSON.stringify({ podUrl: "" }) }
        : good(p, base),
    failing: (p) => p.expect === "config",
    codes: ["bad-config"],
  },
  // /api/runtime-config may be cached (a pod that moved would be misread).
  "config cached": {
    behaviour: (p, base) =>
      p.expect === "config"
        ? { ...goodConfig, cache: "public, max-age=3600" }
        : good(p, base),
    failing: (p) => p.expect === "config",
    codes: ["bad-config"],
  },
  // /api/runtime-config answers an HTML page (the gate, or a 404 shell).
  "config answers HTML": {
    behaviour: (p, base) =>
      p.expect === "config"
        ? { status: 200, body: goodHtml, cache: "no-store" }
        : good(p, base),
    failing: (p) => p.expect === "config",
    codes: ["bad-config"],
  },
  // The session is not recognised: every gated page bounces to /login.
  "sign-in bounce": {
    behaviour: (p, base) =>
      p.signedIn
        ? {
            status: 307,
            location: new URL(
              `/login?return=${encodeURIComponent(p.path)}`,
              base
            ).href,
            body: "",
          }
        : good(p, base),
    failing: (p) => p.signedIn,
    codes: ["status", "no-pod-url-prop"],
  },
  // The gate is open: a signed-out visit renders instead of going to /login.
  "ungated page": {
    behaviour: (p, base) =>
      !p.signedIn && p.expect === "redirect"
        ? { status: 200, body: goodHtml }
        : good(p, base),
    failing: (p) => !p.signedIn && p.expect === "redirect",
    codes: ["status", "location"],
  },
};

function serve(behaviour: Behaviour): Promise<{ url: string; srv: Server }> {
  return new Promise((done) => {
    const srv = createServer((req, res) => {
      const base = `http://${req.headers.host}`;
      const path = new URL(req.url ?? "/", base).pathname;
      const signedIn = (req.headers.cookie ?? "").includes(SESSION_COOKIE);
      const page = pages.find(
        (p) => p.path === path && p.signedIn === signedIn
      );
      const a = page
        ? behaviour(page, base)
        : { status: 404, body: "not a smoke page" };
      res.writeHead(a.status, {
        "content-type": a.json ? "application/json" : "text/html",
        ...(a.cache ? { "cache-control": a.cache } : {}),
        ...(a.location ? { location: a.location } : {}),
      });
      res.end(a.body);
    });
    srv.listen(0, "127.0.0.1", () => {
      const { port } = srv.address() as { port: number };
      done({ url: `http://127.0.0.1:${port}`, srv });
    });
  });
}

async function runAgainst(behaviour: Behaviour): Promise<Result[]> {
  const { url, srv } = await serve(behaviour);
  try {
    return (await smokePages(url)) as Result[];
  } finally {
    await new Promise((c) => srv.close(() => c(null)));
  }
}

describe("the page list (non-vacuity)", () => {
  it("checks signed-in renders, the root redirect, the sign-in gate and a public page", () => {
    const renders = pages.filter(gatedRender);
    expect(renders.length).toBeGreaterThanOrEqual(3);
    expect(renders.map((p) => p.path)).toContain("/home");
    expect(
      pages.some((p) => p.path === "/" && p.signedIn && p.expect === "redirect")
    ).toBe(true);
    expect(
      pages.some(
        (p) =>
          !p.signedIn &&
          p.expect === "redirect" &&
          String(p.to).startsWith("/login?return=")
      )
    ).toBe(true);
    expect(pages.some((p) => !p.signedIn && p.expect === "render")).toBe(true);
  });

  it("every page it renders is a real route of the console", () => {
    // A route is app/<segments>/page.tsx, where any directory level may be a
    // route group `(name)` that adds no segment.
    const routeExists = (dir: string, segs: string[]): boolean => {
      if (
        segs.length === 0 &&
        (existsSync(join(dir, "page.tsx")) || existsSync(join(dir, "route.ts")))
      )
        return true;
      for (const e of readdirSync(dir)) {
        const sub = join(dir, e);
        if (!statSync(sub).isDirectory()) continue;
        if (/^\(.+\)$/.test(e) && routeExists(sub, segs)) return true;
        if (segs.length > 0 && e === segs[0] && routeExists(sub, segs.slice(1)))
          return true;
      }
      return false;
    };
    for (const p of pages)
      expect(routeExists(APP, p.path.split("/").filter(Boolean)), p.path).toBe(
        true
      );
  });

  it("the signed-in rows are gated by the proxy, the public row is not", async () => {
    const { isMatcherExcluded } =
      await import("../../apps/pod-admin/lib/route-policy");
    for (const p of pages.filter((x) => x.signedIn))
      expect(isMatcherExcluded(p.path), p.path).toBe(false);
    for (const p of pages.filter((x) => !x.signedIn && x.expect !== "redirect"))
      expect(isMatcherExcluded(p.path), p.path).toBe(true);
  });

  it("the pod address marker is what the root layout writes, and the config door exists", () => {
    const layout = read("apps/pod-admin/app/layout.tsx");
    // The address travels as a prop of Providers (the RSC payload), from the
    // request-time environment, and no inline script carries it.
    expect(layout).toMatch(/<Providers\s+podUrl=\{serverPodUrl\(\)\}/);
    expect(layout).not.toContain("__SYNAP_POD_ADMIN_RUNTIME__");
    expect(
      POD_URL_PROP.exec(flight(PUBLIC_POD_URL))?.[1],
      "the prop pattern reads the payload shape"
    ).toBe(PUBLIC_POD_URL);
    expect(
      existsSync(join(REPO, "apps/pod-admin/app/api/runtime-config/route.ts"))
    ).toBe(true);
    expect(pages.some((p) => p.path === RUNTIME_CONFIG_PATH)).toBe(true);
    // The empty shell is a body with no attributes; the layout's has some.
    expect(EMPTY_SHELL.startsWith("<body>")).toBe(true);
    expect(layout).toMatch(/<body\s*\n?\s*suppressHydrationWarning/);
  });
});

describe("the checker sees failures (fake consoles)", () => {
  it("a good console passes every row", async () => {
    const results = await runAgainst(good);
    expect(results).toHaveLength(pages.length);
    for (const r of results) expect(r.reasons, label(r.page)).toEqual([]);
  });

  for (const [name, c] of Object.entries(CONSOLES))
    it(`fails on: ${name}`, async () => {
      const results = await runAgainst(c.behaviour);
      const failed = results.filter((r) => r.reasons.length > 0);
      // Non-vacuity: this console is broken on at least one row.
      expect(pages.filter(c.failing).length).toBeGreaterThan(0);
      expect(failed.map((r) => label(r.page)).sort()).toEqual(
        pages.filter(c.failing).map(label).sort()
      );
      const codes = new Set(
        failed.flatMap((r) => r.reasons.map((x) => x.code))
      );
      for (const code of c.codes) expect([...codes], code).toContain(code);
    });

  it("a console that does not answer is a failure, never a pass", async () => {
    const { url, srv } = await serve(good);
    await new Promise((c) => srv.close(() => c(null)));
    const results = (await smokePages(url)) as Result[];
    for (const r of results)
      expect(
        r.reasons.map((x) => x.code),
        label(r.page)
      ).toEqual(["no-answer"]);
  });

  it("a failure names the page, the status and the start of the body", async () => {
    const results = await runAgainst(CONSOLES.incident.behaviour);
    const text = (formatResults(results) as string[]).join("\n");
    expect(text).toContain("✗ GET /home (signed in): status 500, expected 200");
    expect(text).toContain("    status 500");
    expect(text).toContain(JSON.stringify(incidentHtml.slice(0, 200)));
  });

  it("checkPage reads a relative Location against the console's address", () => {
    const root = pages.find((p) => p.path === "/" && p.signedIn) as Page;
    const ok = { status: 307, location: "/home", body: "" };
    expect(checkPage(root, ok, "http://127.0.0.1:1")).toEqual([]);
    const bad = { status: 307, location: "/login?return=%2F", body: "" };
    expect(
      (checkPage(root, bad, "http://127.0.0.1:1") as Reason[]).map(
        (r) => r.code
      )
    ).toEqual(["location"]);
  });
});

describe("the stub pod answers what the console's server code reads", () => {
  let stub: { url: string; calls: unknown[]; close: () => Promise<void> };
  const prev = process.env.POD_URL;
  beforeAll(async () => {
    stub = await startStubPod();
    process.env.POD_URL = stub.url;
    vi.resetModules();
  });
  afterEach(() => vi.resetModules());
  afterAll(async () => {
    if (prev === undefined) delete process.env.POD_URL;
    else process.env.POD_URL = prev;
    await stub.close();
  });
  const signedIn = () => new Headers({ cookie: SESSION_COOKIE });

  it("whoami: an active session for the smoke cookie, none without it", async () => {
    const { checkSession } = await import("../../apps/pod-admin/lib/kratos");
    const yes = await checkSession(signedIn());
    expect(yes.state).toBe("active");
    if (yes.state === "active") {
      expect(yes.identity.id).toMatch(/\S/);
      expect(yes.identity.email).toMatch(/@/);
    }
    expect((await checkSession(new Headers())).state).toBe("none");
  });

  it("the role probe: admin", async () => {
    const { podAdminRole } = await import("../../apps/pod-admin/lib/kratos");
    expect(await podAdminRole(signedIn())).toBe("admin");
  });

  it("onboarding.startState: read, and not due (the root page lands on /home)", async () => {
    const { callPodQuery } = await import("../../apps/pod-admin/lib/pod-trpc");
    const read = await callPodQuery(
      "onboarding.startState",
      undefined,
      signedIn()
    );
    expect(read).toMatchObject({ ok: true, data: { due: false, next: null } });
  });

  it("anything else is a tRPC 404 (listed on a failure), never a silent 200", async () => {
    const { callPodQuery } = await import("../../apps/pod-admin/lib/pod-trpc");
    const read = await callPodQuery("users.me", undefined, signedIn());
    expect(read).toMatchObject({ ok: false, status: 404 });
  });
});

describe("CI runs the smoke where the incident would have been caught", () => {
  /** A job's block: from `  <id>:` to the next job header. */
  const job = (file: string, id: string) => {
    const text = read(file);
    const start = text.search(new RegExp(`^  ${id}:\\n`, "m"));
    expect(start, `${file} job ${id}`).toBeGreaterThanOrEqual(0);
    const rest = text.slice(start + 1);
    const end = rest.search(/^ {2}[a-z][\w-]*:\n/m);
    return end < 0 ? rest : rest.slice(0, end);
  };
  const steps = (block: string) =>
    (block.split(/^ {4}steps:\n/m)[1] ?? "").split(/^ {6}- /m).slice(1);

  // DERIVED: the image runs `node apps/pod-admin/server.js` from a copy of
  // `apps/pod-admin/.next/standalone`, so that is where the build puts it.
  const dockerfile = read("apps/pod-admin/Dockerfile");
  const standalone =
    /COPY --from=builder \S+ \/app\/(apps\/pod-admin\/\.next\/standalone) \.\//.exec(
      dockerfile
    )?.[1];
  const cmd = /CMD \["node", "([^"]+)"\]/.exec(dockerfile)?.[1];

  it("the Release gate's build job runs it on the standalone output, after the build", () => {
    expect(standalone).toBe("apps/pod-admin/.next/standalone");
    expect(cmd).toBe("apps/pod-admin/server.js");
    const s = steps(job(".github/workflows/ci.yml", "gate-build"));
    const build = s.findIndex((x) => /^name: Build\n/.test(x));
    const smoke = s.findIndex((x) =>
      x.includes(
        `node scripts/ci/pod-admin-smoke.mjs --server ${standalone}/${cmd}`
      )
    );
    expect(build).toBeGreaterThanOrEqual(0);
    expect(smoke).toBeGreaterThan(build);
    // A step that cannot fail is not a gate.
    expect(s[smoke]).not.toMatch(/continue-on-error|\|\| true/);
    // The build that produces it runs in that job: `pnpm build` is every
    // package's build, pod-admin's `next build` among them.
    expect(JSON.parse(read("package.json")).scripts.build).toBe(
      "turbo run build"
    );
    expect(
      JSON.parse(read("apps/pod-admin/package.json")).scripts.build
    ).toMatch(/^next build/);
    expect(read("apps/pod-admin/next.config.ts")).toContain(
      'output: "standalone"'
    );
  });

  it("the image job smokes the image it built, before it pushes", () => {
    const s = steps(
      job(".github/workflows/docker-publish.yml", "build-and-push-pod-admin")
    );
    const local = s.findIndex(
      (x) => /docker\/build-push-action/.test(x) && /push: false/.test(x)
    );
    const tag = /tags: (\S+)/.exec(s[local] ?? "")?.[1];
    const smoke = s.findIndex((x) =>
      x.includes(`node scripts/ci/pod-admin-smoke.mjs --image ${tag}`)
    );
    const push = s.findIndex(
      (x) => /docker\/build-push-action/.test(x) && /push: true/.test(x)
    );
    expect(local).toBeGreaterThanOrEqual(0);
    expect(s[local]).toMatch(/load: true/);
    expect(tag).toBeTruthy();
    expect(smoke).toBeGreaterThan(local);
    expect(push).toBeGreaterThan(smoke);
    expect(s[smoke]).not.toMatch(/continue-on-error|\|\| true/);
    // What ships is the build the smoke ran: the push builds the same inputs
    // (context, Dockerfile, labels, platform, cache), every layer a cache hit.
    const inputs = (x: string) =>
      x
        .split("\n")
        .filter((l) =>
          /^\s+(context|file|labels|platforms|cache-from|cache-to|build-args):/.test(
            l
          )
        )
        .map((l) => l.trim());
    expect(inputs(s[push]).length).toBeGreaterThanOrEqual(5);
    expect(inputs(s[local])).toEqual(inputs(s[push]));
  });

  it("every change to the console runs the Release gate (the smoke is not skipped)", () => {
    const none = () => [];
    const tier = () => ({ scope: "selected", tests: [], e2e: false, why: [] });
    for (const f of [
      "apps/pod-admin/app/(admin)/home/page.tsx",
      "apps/pod-admin/next.config.ts",
      "apps/pod-admin/package.json",
      "packages/types/src/index.ts",
      "scripts/ci/pod-admin-smoke.mjs",
    ]) {
      const d = decide({
        event: "pull_request",
        headRef: "feat/x",
        baseRef: "main",
        draft: false,
        files: [f],
        siblingTests: none,
        tier,
      });
      expect(d.gate, f).toBe(true);
    }
  });
});

describe("the exit code is the verdict `synap update` reads (H2)", () => {
  // `synap update` refuses a console as BROKEN only on PAGES_FAILED; any other
  // non-zero code means the smoke did not run. Node itself exits 1 on an
  // uncaught error or a missing script, so 1 must never mean "a page failed".
  const SMOKE = fileURLToPath(
    new URL("./pod-admin-smoke.mjs", import.meta.url)
  );
  let dir = "";
  let fake = "";
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), "pod-admin-smoke-exit-"));
    fake = join(dir, "server.mjs");
    // A console the REAL smoke boots with `--server`: it reads PORT/HOSTNAME
    // as Next's standalone server does. FAKE_CONSOLE: good | incident | crash.
    writeFileSync(
      fake,
      `import { createServer } from "node:http";
import { PAGES, SESSION_COOKIE } from ${JSON.stringify(new URL("./pod-admin-smoke.mjs", import.meta.url).href)};
const mode = process.env.FAKE_CONSOLE;
if (mode === "crash") { console.error("boom at boot"); process.exit(1); }
const good = ${JSON.stringify(goodHtml)};
const incident = ${JSON.stringify(incidentHtml)};
const config = ${JSON.stringify(goodConfig.body)};
createServer((req, res) => {
  const base = "http://" + req.headers.host;
  const path = new URL(req.url, base).pathname;
  if (path === "/api/health") { res.writeHead(200); return res.end("ok"); }
  const signedIn = (req.headers.cookie ?? "").includes(SESSION_COOKIE);
  const page = PAGES.find((p) => p.path === path && p.signedIn === signedIn);
  if (!page) { res.writeHead(404); return res.end(); }
  if (page.expect === "config") {
    res.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" });
    return res.end(config);
  }
  if (page.expect === "render") {
    const broken = mode === "incident" && page.signedIn;
    res.writeHead(broken ? 500 : 200, { "content-type": "text/html" });
    return res.end(broken ? incident : good);
  }
  const to = page.to instanceof RegExp ? "/home" : page.to;
  res.writeHead(307, { location: new URL(to, base).href });
  res.end();
}).listen(Number(process.env.PORT), process.env.HOSTNAME);
`
    );
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  const smoke = (args: string[], consoleMode = "good") =>
    spawnSync(process.execPath, [SMOKE, ...args], {
      env: { ...process.env, FAKE_CONSOLE: consoleMode, GITHUB_ACTIONS: "" },
      encoding: "utf8",
      timeout: 120_000,
    });

  it("one code per verdict, none of them node's own 1", () => {
    expect(EXIT).toEqual({ PASSED: 0, NOT_RUN: 2, PAGES_FAILED: 3 });
    expect(EXIT.PAGES_FAILED).not.toBe(1);
  });

  it("a console that renders every page: PASSED", { timeout: 120_000 }, () => {
    const r = smoke(["--server", fake]);
    expect(r.status, r.stdout + r.stderr).toBe(EXIT.PASSED);
    expect(r.stdout).toContain(`All ${pages.length} pages as expected`);
  });

  it(
    "the incident (signed-in pages 500): PAGES_FAILED",
    { timeout: 120_000 },
    () => {
      const r = smoke(["--server", fake], "incident");
      expect(r.status, r.stdout + r.stderr).toBe(EXIT.PAGES_FAILED);
      expect(r.stdout).toContain(
        "✗ GET /home (signed in): status 500, expected 200"
      );
    }
  );

  it(
    "a console that never starts: NOT_RUN, never PAGES_FAILED",
    { timeout: 120_000 },
    () => {
      const r = smoke(["--server", fake], "crash");
      expect(r.status, r.stdout + r.stderr).toBe(EXIT.NOT_RUN);
      expect(r.stderr).toContain("the console exited before it answered");
    }
  );

  it("bad usage or a missing server: NOT_RUN", () => {
    expect(smoke(["--nope"]).status).toBe(EXIT.NOT_RUN);
    expect(smoke(["--server", join(dir, "absent.js")]).status).toBe(
      EXIT.NOT_RUN
    );
  });
});

describe("`synap update` runs the smoke the image ships, as CI runs it (H2)", () => {
  const synap = read("synap");
  const dockerfile = read("apps/pod-admin/Dockerfile");
  // DERIVED from the engine: the command it runs inside the console image.
  const cmd = /^_UE_SMOKE_CMD=\(([^)]+)\)$/m.exec(synap)?.[1]?.split(/\s+/);
  const serverCmd = /CMD \["node", "([^"]+)"\]/.exec(dockerfile)?.[1];

  it("the engine runs this script, with --server = the image's own server", () => {
    expect(cmd).toEqual([
      "node",
      "scripts/ci/pod-admin-smoke.mjs",
      "--server",
      serverCmd,
    ]);
  });

  it("the image ships the script at that path, in the stage that runs", () => {
    const runner = dockerfile.slice(dockerfile.search(/^FROM \S+ AS runner$/m));
    expect(runner).toMatch(/^WORKDIR \/app$/m);
    expect(runner).toMatch(
      new RegExp(
        `^COPY (--chown=\\S+ )?scripts/ci/pod-admin-smoke\\.mjs \\./${cmd?.[1]?.replace(/\./g, "\\.")}$`,
        "m"
      )
    );
    // Node built-ins only: the runner stage has no node_modules for it.
    const imports = [
      ...read("scripts/ci/pod-admin-smoke.mjs").matchAll(
        /^import .* from "([^"]+)";$/gm
      ),
    ].map((m) => m[1]);
    expect(imports.length).toBeGreaterThan(0);
    for (const i of imports) expect(i, i).toMatch(/^node:/);
  });

  it("the engine refuses a console as broken only on PAGES_FAILED", () => {
    const fn = synap.slice(
      synap.indexOf("_ue_console_smoke() {"),
      synap.indexOf("\n}\n", synap.indexOf("_ue_console_smoke() {"))
    );
    expect(fn).toContain(`"\${_UE_SMOKE_CMD[@]}"`);
    // `case "$rc"`: 0 passed, PAGES_FAILED → 1 (broken), the rest → 2 (did not run).
    expect(fn).toMatch(
      new RegExp(`\\n\\s+${EXIT.PAGES_FAILED}\\)\\n[^]*?return 1 ;;`)
    );
    expect(fn.match(/return 1\b/g)).toHaveLength(1);
  });

  it("CI's image job runs the same command inside the image, before the push", () => {
    const text = read(".github/workflows/docker-publish.yml");
    const start = text.search(/^ {2}build-and-push-pod-admin:\n/m);
    const rest = text.slice(start + 1);
    const end = rest.search(/^ {2}[a-z][\w-]*:\n/m);
    const s = (
      rest.slice(0, end < 0 ? undefined : end).split(/^ {4}steps:\n/m)[1] ?? ""
    )
      .split(/^ {6}- /m)
      .slice(1);
    const local = s.findIndex(
      (x) => /docker\/build-push-action/.test(x) && /push: false/.test(x)
    );
    const tag = /tags: (\S+)/.exec(s[local] ?? "")?.[1];
    const inImage = s.findIndex((x) =>
      x.includes(`run: docker run --rm ${tag} ${cmd?.join(" ")}\n`)
    );
    const push = s.findIndex(
      (x) => /docker\/build-push-action/.test(x) && /push: true/.test(x)
    );
    expect(tag).toBeTruthy();
    expect(inImage).toBeGreaterThan(local);
    expect(push).toBeGreaterThan(inImage);
    expect(s[inImage]).not.toMatch(/continue-on-error|\|\| true/);
  });
});
