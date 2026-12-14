#!/usr/bin/env node
/**
 * pod-admin-smoke — boot the BUILT pod admin console against a stub pod and
 * render signed-in pages, so a server render crash fails CI, not production.
 *
 * ── WHY (incident 10 Dec 2026, pod document 075e5210, hardening H1) ─────────
 * After a deploy, EVERY signed-in pod admin page answered HTTP 500 while the
 * public pages and `/health` answered fine: Next 16.4.2's SSR effect rewrite
 * produced `ReferenceError: Cannot access 'l' before initialization` in the
 * built bundle (fixed in backend#1804). On a server render error Next sends a
 * 500 with an EMPTY shell (`<body><div hidden=""><!--$--><!--/$--></div>`,
 * no root layout) and the browser renders client-side. Then the pod address
 * was an inline script that never ran, so the console talked to its own
 * origin. It now travels as the root layout's `podUrl` prop (in the RSC
 * payload the page carries) and from `/api/runtime-config`; no inline script. CI booted only the API, and the image job had no smoke at all, so
 * this could only be found in production.
 *
 * ── WHAT IT DOES ─────────────────────────────────────────────────────────────
 *   1. A STUB POD (node http, free port) answers only what the console asks
 *      from the server: Kratos whoami (an active session for the smoke
 *      cookie, 401 without one), the admin role probe `sync.getStatus` (200 =
 *      admin) and `onboarding.startState` (not due). Anything else is a tRPC
 *      404 and is listed on a failure.
 *   2. The console server: the Next standalone output (`--server <server.js>`)
 *      or the exact image about to be pushed (`--image <tag>`, `docker run
 *      --network host`), with POD_URL = the stub and POD_PUBLIC_URL =
 *      PUBLIC_POD_URL.
 *   3. Every row of PAGES, checked by `checkPage` (status, the pod address
 *      in the RSC payload, no empty shell, the redirect target).
 *
 * Usage:
 *   node scripts/ci/pod-admin-smoke.mjs --server apps/pod-admin/.next/standalone/apps/pod-admin/server.js
 *   node scripts/ci/pod-admin-smoke.mjs --image pod-admin:smoke-test
 *   docker run --rm <pod-admin image> node scripts/ci/pod-admin-smoke.mjs --server apps/pod-admin/server.js
 * The last form is what `synap update` runs before it installs a release's
 * console (the image ships this file, apps/pod-admin/Dockerfile; H2).
 *
 * Exit (EXIT below): 0 every page as expected; 3 the smoke RAN and a page
 * failed (the only answer on which `synap update` refuses the console as
 * broken); 2 the smoke could not run (bad usage, the console did not start,
 * the stub could not listen, the smoke itself threw). Not 1: node exits 1 on
 * its own for an uncaught error or a missing script, which must never read as
 * "the console is broken". Tripwire: pod-admin-smoke.tripwire.test.ts.
 */
import { spawn, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { createServer } from "node:http";
import { createServer as createNetServer } from "node:net";
import { dirname, resolve } from "node:path";
import { pathToFileURL } from "node:url";

/** The browser-facing pod address the console must hand to its pages. */
export const PUBLIC_POD_URL = "https://pod.smoke.test";
/**
 * The Kratos cookie a signed-in browser sends (`lib/gate-cache.ts` keys its
 * 30 s memory on it; the stub accepts any non-empty value).
 */
export const SESSION_COOKIE = "ory_kratos_session=smoke";
/**
 * The root layout hands `Providers` the pod address as a prop
 * (`app/layout.tsx`), which Next writes into the page's RSC payload as
 * `"podUrl":"<address>"` (backslash-escaped inside the payload's JS string).
 * A page that only HAS the address elsewhere (a stray string) is not enough:
 * the key and the address must sit together.
 */
export const POD_URL_PROP = /podUrl\\*"\s*:\s*\\*"([^"\\]*)/;
/** The console's own door for the same address (`app/api/runtime-config/route.ts`). */
export const RUNTIME_CONFIG_PATH = "/api/runtime-config";
/**
 * Next's error shell: a body with no attributes (the root layout did not
 * render, so no `className`) opening on the hidden boundary. Seen verbatim on
 * every signed-in page on 10 Dec 2026.
 */
export const EMPTY_SHELL = '<body><div hidden=""><!--$--><!--/$--></div>';

/**
 * THE PAGES, one list. `signedIn` sends SESSION_COOKIE.
 *   render    200, the pod address in the RSC payload, no empty shell
 *   config    200 JSON `{podUrl}` = the public pod URL, never cached
 *   redirect  307 to `to` (path + query; a string is exact, a RegExp matches)
 */
export const PAGES = [
  { path: "/home", signedIn: true, expect: "render" },
  { path: "/workspaces", signedIn: true, expect: "render" },
  { path: "/settings/security", signedIn: true, expect: "render" },
  {
    path: "/",
    signedIn: true,
    expect: "redirect",
    to: /^\/(home|start)([/?].*)?$/,
  },
  { path: "/login", signedIn: false, expect: "render" },
  { path: RUNTIME_CONFIG_PATH, signedIn: false, expect: "config" },
  {
    path: "/home",
    signedIn: false,
    expect: "redirect",
    to: `/login?return=${encodeURIComponent("/home")}`,
  },
];

/** The exit codes, one meaning each (header). `synap update` reads them. */
export const EXIT = Object.freeze({ PASSED: 0, NOT_RUN: 2, PAGES_FAILED: 3 });

const REQUEST_TIMEOUT_MS = 30_000;
const READY_TIMEOUT_MS = 90_000;

// ── the assertion core ───────────────────────────────────────────────────────

/** `GET /home (signed in)`: how a row is named in every message. */
export const pageLabel = (page) =>
  `GET ${page.path} (${page.signedIn ? "signed in" : "signed out"})`;

/**
 * What is wrong with one answer, as `{code, text}` rows; empty = as expected.
 * `res` is `{status, location, body, error?}`, `baseUrl` resolves a relative
 * Location. Codes: no-answer, status, empty-shell, no-pod-url-prop,
 * wrong-pod-url, location, bad-config.
 */
export function checkPage(page, res, baseUrl) {
  if (res.error)
    return [{ code: "no-answer", text: `no answer: ${res.error}` }];
  const reasons = [];
  if (page.expect === "render") {
    if (res.status !== 200)
      reasons.push({
        code: "status",
        text: `status ${res.status}, expected 200`,
      });
    if (res.body.includes(EMPTY_SHELL))
      reasons.push({
        code: "empty-shell",
        text: "Next's empty error shell: the server render threw (read the console log below)",
      });
    const prop = POD_URL_PROP.exec(res.body);
    if (!prop)
      reasons.push({
        code: "no-pod-url-prop",
        text: `no "podUrl" prop in the page's RSC payload: the root layout did not hand Providers the pod address`,
      });
    else if (prop[1] !== PUBLIC_POD_URL)
      reasons.push({
        code: "wrong-pod-url",
        text: `the podUrl prop is ${JSON.stringify(prop[1])}, expected ${JSON.stringify(PUBLIC_POD_URL)} (POD_PUBLIC_URL not read at request time)`,
      });
    if (/__SYNAP_POD_ADMIN_RUNTIME__/.test(res.body))
      reasons.push({
        code: "inline-script",
        text: "the page still carries the removed inline runtime script",
      });
    return reasons;
  }
  if (page.expect === "config") {
    if (res.status !== 200)
      reasons.push({
        code: "status",
        text: `status ${res.status}, expected 200`,
      });
    let json = null;
    try {
      json = JSON.parse(res.body);
    } catch {
      /* reported below */
    }
    if (!json || json.podUrl !== PUBLIC_POD_URL)
      reasons.push({
        code: "bad-config",
        text: `body is not ${JSON.stringify({ podUrl: PUBLIC_POD_URL })}`,
      });
    if (!/no-store/.test(res.cacheControl ?? ""))
      reasons.push({
        code: "bad-config",
        text: `Cache-Control is ${JSON.stringify(res.cacheControl)}, expected no-store`,
      });
    return reasons;
  }
  if (page.expect === "redirect") {
    if (res.status !== 307)
      reasons.push({
        code: "status",
        text: `status ${res.status}, expected 307`,
      });
    const where = res.location
      ? (() => {
          const u = new URL(res.location, baseUrl);
          return `${u.pathname}${u.search}`;
        })()
      : null;
    const ok =
      where !== null &&
      (page.to instanceof RegExp ? page.to.test(where) : where === page.to);
    if (!ok)
      reasons.push({
        code: "location",
        text: `Location ${where ?? "(none)"}, expected ${page.to}`,
      });
    return reasons;
  }
  throw new Error(`unknown expectation ${page.expect} for ${page.path}`);
}

/** One request, never redirected, its body read whole. */
export async function requestPage(baseUrl, page) {
  try {
    const res = await fetch(new URL(page.path, baseUrl), {
      redirect: "manual",
      headers: {
        accept: "text/html",
        "user-agent": "pod-admin-smoke",
        ...(page.signedIn ? { cookie: SESSION_COOKIE } : {}),
      },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    return {
      status: res.status,
      location: res.headers.get("location"),
      cacheControl: res.headers.get("cache-control"),
      body: await res.text(),
    };
  } catch (e) {
    return {
      status: 0,
      location: null,
      body: "",
      error: e?.cause?.message ?? e?.message ?? String(e),
    };
  }
}

/** Every row against a running console: `[{page, res, reasons}]`. */
export async function smokePages(baseUrl, pages = PAGES) {
  const results = [];
  for (const page of pages) {
    const res = await requestPage(baseUrl, page);
    results.push({ page, res, reasons: checkPage(page, res, baseUrl) });
  }
  return results;
}

/** The report lines: one per row, and for a failed row its evidence. */
export function formatResults(results) {
  const lines = [];
  for (const { page, res, reasons } of results) {
    if (reasons.length === 0) {
      lines.push(
        `✓ ${pageLabel(page)}: ${res.status}${res.location ? ` → ${res.location}` : ""}`
      );
      continue;
    }
    lines.push(
      `✗ ${pageLabel(page)}: ${reasons.map((r) => r.text).join("; ")}`
    );
    lines.push(
      `    status ${res.status}${res.location ? `, Location ${res.location}` : ""}`
    );
    lines.push(
      `    body: ${JSON.stringify(res.body.slice(0, 200))}${res.body.length > 200 ? " …" : ""}`
    );
  }
  return lines;
}

// ── the stub pod ─────────────────────────────────────────────────────────────

const SMOKE_IDENTITY = {
  id: "5e0c4e00-0000-4000-8000-00000000c0de",
  traits: { email: "smoke@pod.smoke.test", name: "Smoke Test" },
};

const trpcData = (json) => ({ result: { data: { json } } });
const trpcError = (httpStatus, message) => ({
  error: {
    json: {
      message,
      code: httpStatus === 401 ? -32001 : -32004,
      data: {
        code: httpStatus === 401 ? "UNAUTHORIZED" : "NOT_FOUND",
        httpStatus,
      },
    },
  },
});

const hasSessionCookie = (cookieHeader) =>
  String(cookieHeader ?? "")
    .split(";")
    .some((part) => {
      const eq = part.indexOf("=");
      return (
        eq > 0 &&
        part.slice(0, eq).trim() === "ory_kratos_session" &&
        part.slice(eq + 1).trim() !== ""
      );
    });

/**
 * The answers the stub gives, by path. Read by the console's proxy
 * (`lib/kratos.ts` checkSession, podAdminRole) and the root page
 * (`onboarding.startState`, `app/page.tsx`).
 */
export function stubAnswer(method, path, cookieHeader) {
  const signedIn = hasSessionCookie(cookieHeader);
  if (method === "GET" && path === "/.ory/kratos/public/sessions/whoami")
    return signedIn
      ? {
          status: 200,
          body: {
            id: "5e0c4e00-0000-4000-8000-0000005e5510",
            active: true,
            identity: { ...SMOKE_IDENTITY, schema_id: "default" },
          },
        }
      : {
          status: 401,
          body: {
            error: {
              code: 401,
              status: "Unauthorized",
              message: "No valid session credentials found in the request.",
            },
          },
        };
  if (method === "GET" && path === "/trpc/sync.getStatus")
    return signedIn
      ? { status: 200, body: trpcData({ smoke: true }) }
      : { status: 401, body: trpcError(401, "Not signed in") };
  if (method === "GET" && path === "/trpc/onboarding.startState")
    return {
      status: 200,
      body: trpcData({ due: false, journey: null, next: null, cloud: null }),
    };
  return null;
}

/** The stub pod on 127.0.0.1, a free port. `calls` = every request seen. */
export function startStubPod() {
  const calls = [];
  const server = createServer((req, res) => {
    const path = new URL(req.url ?? "/", "http://stub").pathname;
    const answer = stubAnswer(req.method ?? "GET", path, req.headers.cookie);
    calls.push({
      method: req.method,
      path,
      status: answer?.status ?? 404,
      known: answer !== null,
    });
    const { status, body } = answer ?? {
      status: 404,
      body: trpcError(404, `${path} is not answered by the smoke stub pod`),
    };
    res.writeHead(status, { "content-type": "application/json" });
    res.end(JSON.stringify(body));
  });
  return new Promise((done, fail) => {
    server.once("error", fail);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      done({
        url: `http://127.0.0.1:${port}`,
        calls,
        close: () => new Promise((c) => server.close(() => c())),
      });
    });
  });
}

// ── the console server ───────────────────────────────────────────────────────

/** A port nothing listens on right now. */
export function freePort() {
  return new Promise((done, fail) => {
    const s = createNetServer();
    s.once("error", fail);
    s.listen(0, "127.0.0.1", () => {
      const { port } = s.address();
      s.close(() => done(port));
    });
  });
}

function startConsole({ server, image }, { port, podUrl }) {
  const env = {
    PORT: String(port),
    HOSTNAME: "127.0.0.1",
    POD_URL: podUrl,
    POD_PUBLIC_URL: PUBLIC_POD_URL,
    NODE_ENV: "production",
    NEXT_TELEMETRY_DISABLED: "1",
  };
  let child;
  let containerName = null;
  if (server) {
    const serverJs = resolve(server);
    child = spawn(process.execPath, [serverJs], {
      cwd: dirname(serverJs),
      env: { ...process.env, ...env },
      stdio: ["ignore", "pipe", "pipe"],
    });
  } else {
    containerName = `pod-admin-smoke-${process.pid}`;
    const envArgs = Object.entries(env).flatMap(([k, v]) => [
      "-e",
      `${k}=${v}`,
    ]);
    child = spawn(
      "docker",
      [
        "run",
        "--rm",
        "--name",
        containerName,
        "--network",
        "host",
        ...envArgs,
        image,
      ],
      { stdio: ["ignore", "pipe", "pipe"] }
    );
  }
  const log = [];
  const keep = (d) => {
    for (const line of String(d).split("\n")) if (line) log.push(line);
    if (log.length > 400) log.splice(0, log.length - 400);
  };
  child.stdout.on("data", keep);
  child.stderr.on("data", keep);
  const exited = new Promise((done) =>
    child.on("close", (code, signal) => done({ code, signal }))
  );
  child.on("error", (e) => log.push(`spawn error: ${e.message}`));
  return {
    log,
    exited,
    stop: async () => {
      if (containerName)
        spawnSync("docker", ["rm", "-f", containerName], { stdio: "ignore" });
      child.kill("SIGTERM");
      const timer = setTimeout(() => child.kill("SIGKILL"), 5_000);
      await exited;
      clearTimeout(timer);
    },
  };
}

/** Waits for `/api/health` (never gated, `app/api/health/route.ts`). */
async function waitReady(baseUrl, exited) {
  const deadline = Date.now() + READY_TIMEOUT_MS;
  let gone = null;
  exited.then((x) => (gone = x));
  while (Date.now() < deadline) {
    if (gone)
      return `the console exited before it answered (code ${gone.code}, signal ${gone.signal})`;
    try {
      const res = await fetch(new URL("/api/health", baseUrl), {
        signal: AbortSignal.timeout(2_000),
      });
      if (res.status === 200) return null;
    } catch {
      // not listening yet
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  return `the console did not answer /api/health within ${READY_TIMEOUT_MS / 1000} s`;
}

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const eq = argv[i].indexOf("=");
    const k = eq < 0 ? argv[i] : argv[i].slice(0, eq);
    const v = eq < 0 ? argv[++i] : argv[i].slice(eq + 1);
    if (k === "--server") out.server = v;
    else if (k === "--image") out.image = v;
    else return null;
  }
  return out.server || out.image ? out : null;
}

const inActions = () => process.env.GITHUB_ACTIONS === "true";

async function main(argv) {
  const args = parseArgs(argv);
  if (!args) {
    console.error(
      "usage: pod-admin-smoke.mjs --server <standalone server.js> | --image <tag>"
    );
    return EXIT.NOT_RUN;
  }
  if (args.server && !existsSync(args.server)) {
    const msg = `${args.server} does not exist: the pod admin build did not produce its standalone output (next.config.ts output: "standalone")`;
    console.error(inActions() ? `::error::${msg}` : msg);
    return EXIT.NOT_RUN;
  }
  const stub = await startStubPod();
  const port = await freePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const target = args.server ? `server ${args.server}` : `image ${args.image}`;
  console.log(
    `Pod admin render smoke: ${target} on ${baseUrl}, stub pod ${stub.url}`
  );
  const consoleProc = startConsole(args, { port, podUrl: stub.url });
  const started = Date.now();
  let code = EXIT.PASSED;
  try {
    const notReady = await waitReady(baseUrl, consoleProc.exited);
    if (notReady) {
      console.error(inActions() ? `::error::${notReady}` : notReady);
      console.error("── console log (last 60 lines) ──");
      console.error(consoleProc.log.slice(-60).join("\n"));
      return EXIT.NOT_RUN;
    }
    console.log(`Console ready after ${Date.now() - started} ms`);
    const results = await smokePages(baseUrl);
    for (const line of formatResults(results)) console.log(line);
    const failed = results.filter((r) => r.reasons.length > 0);
    if (failed.length > 0) {
      code = EXIT.PAGES_FAILED;
      if (inActions())
        for (const f of failed)
          console.log(
            `::error title=Pod admin render smoke::${pageLabel(f.page)}: ${f.reasons.map((r) => r.text).join("; ")}`
          );
      const unknown = stub.calls.filter((c) => !c.known);
      if (unknown.length)
        console.log(
          `Stub pod answered 404 to: ${[...new Set(unknown.map((c) => `${c.method} ${c.path}`))].join(", ")}`
        );
      console.log("── console log (last 60 lines) ──");
      console.log(consoleProc.log.slice(-60).join("\n"));
    } else {
      console.log(
        `All ${results.length} pages as expected in ${Date.now() - started} ms`
      );
    }
  } finally {
    await consoleProc.stop();
    await stub.close();
  }
  return code;
}

/** main, where anything it throws is "could not run", never "a page failed". */
export async function run(argv) {
  try {
    return await main(argv);
  } catch (e) {
    console.error(`the smoke could not run: ${e?.stack ?? e}`);
    return EXIT.NOT_RUN;
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href)
  process.exitCode = await run(process.argv.slice(2));
