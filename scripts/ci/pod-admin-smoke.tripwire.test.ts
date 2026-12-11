/**
 * The pod admin render smoke (scripts/ci/pod-admin-smoke.mjs) must SEE the
 * 10 Dec 2026 incident: every signed-in page answered 500 with Next's empty
 * shell and no runtime script (pod document 075e5210, H1). A smoke that
 * passes a broken console is worse than none, so this file runs the
 * checker against small in-process "consoles": a good one passes, and each
 * broken one (the incident, no runtime script, a wrong pod address, a
 * sign-in bounce, an ungated page) fails with its own reason. It also pins
 * that the stub pod answers what the console's real server code reads, and
 * that CI runs the smoke where the incident would have been caught: the
 * Release gate's build and the pod admin image before it is pushed. Named
 * `*.tripwire.test.ts` so `pnpm tripwires` (CI) runs it.
 */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { createServer, type Server } from "node:http";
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
  PAGES,
  PUBLIC_POD_URL,
  RUNTIME_SCRIPT,
  RUNTIME_WITH_POD_URL,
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
const goodHtml = `<!DOCTYPE html><html lang="en"><head><title>Pod Console</title></head><body class="bg-background"><script>window.__SYNAP_POD_ADMIN_RUNTIME__=${JSON.stringify({ podUrl: PUBLIC_POD_URL })};</script><main>ok</main></body></html>`;
// Verbatim shape of the 10 Dec 2026 answer (root layout not rendered).
const incidentHtml = `<!DOCTYPE html><html><head><meta charset="utf-8"/></head><body><div hidden=""><!--$--><!--/$--></div><script src="/_next/static/chunks/webpack.js" async=""></script></body></html>`;

type Answer = { status: number; location?: string; body: string };
type Behaviour = (page: Page, base: string) => Answer;

const target = (p: Page) =>
  p.to instanceof RegExp ? "/home" : (p.to ?? "/home");
const good: Behaviour = (p, base) =>
  p.expect === "render"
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
    codes: ["status", "empty-shell", "no-runtime-script"],
  },
  // 200, but the page came without the root layout's runtime script.
  "no runtime script": {
    behaviour: (p, base) =>
      p.expect === "render"
        ? { status: 200, body: "<html><body class='x'>ok</body></html>" }
        : good(p, base),
    failing: (p) => p.expect === "render",
    codes: ["no-runtime-script"],
  },
  // The runtime script without the pod address (POD_PUBLIC_URL not read).
  "wrong pod address": {
    behaviour: (p, base) =>
      p.expect === "render"
        ? { status: 200, body: goodHtml.replace(PUBLIC_POD_URL, "") }
        : good(p, base),
    failing: (p) => p.expect === "render",
    codes: ["wrong-pod-url"],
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
    codes: ["status", "no-runtime-script"],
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
        "content-type": "text/html",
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
      if (segs.length === 0 && existsSync(join(dir, "page.tsx"))) return true;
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
    for (const p of pages.filter((x) => !x.signedIn && x.expect === "render"))
      expect(isMatcherExcluded(p.path), p.path).toBe(true);
  });

  it("the runtime marker is what the root layout writes", () => {
    const layout = read("apps/pod-admin/app/layout.tsx");
    expect(layout).toContain(
      "`window.__SYNAP_POD_ADMIN_RUNTIME__=${JSON.stringify({ podUrl })"
    );
    expect(layout).toContain(
      "<script dangerouslySetInnerHTML={{ __html: runtimeConfigScript() }} />"
    );
    expect(RUNTIME_WITH_POD_URL.startsWith(RUNTIME_SCRIPT)).toBe(true);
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
