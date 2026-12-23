#!/usr/bin/env node
/**
 * Page-timing runner (design "Page timing design", section 11 steps 1-3).
 *
 * Measures TIME TO DATA for a few pod admin pages on ONE allowlisted pod, keeps
 * the last 30 nights as a local series, and PRINTS what the finding rule would
 * file. It files nothing and posts no observation.
 *
 * Not shipped in any image; needs `playwright-core` plus a chromium on the box
 * (the devbox has both). Run on the devbox, never against the founder's pod:
 *
 *   node scripts/page-timing/run.mjs [--config scripts/page-timing/config.json]
 *
 * Sign-in: SYNAP_PERF_EMAIL / SYNAP_PERF_PASSWORD, from the environment or from
 * ~/.config/synap-perf.env (KEY=VALUE lines). Absent: the run stops, clearly.
 *
 * The runner is a person-shaped client: GET navigations only. Any non-GET
 * request is aborted and the run records it as an error; the ONE exception is
 * the Kratos login submit (POST .../self-service/login) during sign-in. Any URL
 * outside the config's allowlist is aborted the same way. Service workers are
 * blocked and WebSockets are never connected to the pod (a socket can carry
 * writes; the timed pages are read-based, so no realtime is needed).
 * `surfaces.frameRead` is a tRPC query, so it is a GET (checked in
 * packages/api surface-frame-read.ts and the SDK's podBatchLinks: queries only
 * go POST with methodOverride, which pod admin does not set).
 * A pod read that fails (status >= 400, 207, or an error item in a frameRead
 * body) makes the run `error`: a failed read is never a fast time.
 *
 * Signals (the ONE table is `config.pages[].signal`, read by `waitForSignal`):
 *   aria-busy-gone  no `main [aria-busy=true]` AND `contentSelector` present
 *   last-frame-read the frame posted `mountedMessage`, then the last
 *                   `surfaces.frameRead` resource end (reads gone quiet)
 * Timeout -> status timeout; an error page -> status error + its visible text;
 * a signal that cannot be read -> no-signal. Never a guessed number.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir, loadavg, cpus } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { evaluate, median } from "./finding-rule.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const KEEP_NIGHTS = 30;

function loadEnvFile(path) {
  const out = {};
  if (!existsSync(path)) return out;
  for (const line of readFileSync(path, "utf8").split("\n")) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/.exec(line);
    if (m) out[m[1]] = m[2].replace(/^(["'])(.*)\1$/, "$2");
  }
  return out;
}

function readCredentials(env = process.env) {
  const file = loadEnvFile(join(homedir(), ".config", "synap-perf.env"));
  const email = env.SYNAP_PERF_EMAIL || file.SYNAP_PERF_EMAIL;
  const password = env.SYNAP_PERF_PASSWORD || file.SYNAP_PERF_PASSWORD;
  if (!email || !password) {
    throw new Error(
      "SYNAP_PERF_EMAIL and SYNAP_PERF_PASSWORD are not set (environment or ~/.config/synap-perf.env). " +
        "The perf-bot identity must be created on the lab pod first; this runner never creates one."
    );
  }
  return { email, password };
}

function validateConfig(config) {
  const origin = new URL(config.pod).origin;
  const allowed = config.allowlist.map((u) => new URL(u).origin);
  if (!allowed.includes(origin)) {
    throw new Error(
      `pod ${origin} is not in the allowlist ${allowed.join(", ")}`
    );
  }
  for (const [k, v] of Object.entries(config.refs)) {
    if (!v || String(v).startsWith("REPLACE")) {
      throw new Error(
        `config.refs.${k} is still a placeholder: pin the reference id first`
      );
    }
  }
  return { origin, allowed };
}

function routeFor(page, refs) {
  return page.route.replace(/\{(\w+)\}/g, (_, k) => {
    if (!(k in refs)) throw new Error(`route ${page.route} needs refs.${k}`);
    return encodeURIComponent(refs[k]).replace(/%2C/g, ",");
  });
}

/** Paris calendar day, so a 04:30 run and a re-run the same morning are one night. */
function nightOf(date = new Date()) {
  return date.toLocaleDateString("sv-SE", { timeZone: "Europe/Paris" });
}

/** Median of the ok runs when at least 2 of 3 are ok; else the dominant failure. */
function nightFromRuns(runs) {
  const ok = runs.filter((r) => r.status === "ok").map((r) => r.ms);
  if (ok.length >= 2 || (runs.length === 1 && ok.length === 1)) {
    return { status: "ok", medianMs: Math.round(median(ok)) };
  }
  const order = ["error", "timeout", "no-signal"];
  const fails = runs.filter((r) => r.status !== "ok").map((r) => r.status);
  const status = order.find((s) => fails.includes(s)) ?? "error";
  return { status, medianMs: null };
}

const LOGIN_SUBMIT = /\/self-service\/login$/;

async function guardContext(context, allowed, state) {
  if (typeof context.routeWebSocket !== "function") {
    throw new Error(
      "this playwright-core cannot block WebSockets (needs routeWebSocket); update it on the devbox"
    );
  }
  // A socket can carry writes and the timed pages are read-based: never connect one.
  await context.routeWebSocket(/.*/, (ws) => {
    state.violations.push(`blocked websocket ${ws.url().split("?")[0]}`);
  });
  await context.route("**/*", (route) => {
    const req = route.request();
    const url = req.url();
    if (/^(data|blob|about):/.test(url)) return route.continue();
    const u = new URL(url);
    if (!allowed.includes(u.origin)) {
      state.violations.push(
        `blocked url outside allowlist: ${u.origin}${u.pathname}`
      );
      return route.abort();
    }
    const isLoginSubmit =
      state.signingIn &&
      req.method() === "POST" &&
      LOGIN_SUBMIT.test(u.pathname);
    if (req.method() !== "GET" && !isLoginSubmit) {
      state.violations.push(`refused ${req.method()} ${u.pathname}`);
      return route.abort();
    }
    return route.continue();
  });
}

/** Failed pod reads on this page: a failed read is never a fast time. */
function watchReads(page, state) {
  page.on("response", async (res) => {
    const u = new URL(res.url());
    const isRead = u.pathname.includes("/trpc/");
    if (!isRead) return;
    const status = res.status();
    if (status >= 400 || status === 207) {
      state.failedReads.push(`${status} ${u.pathname}`);
      return;
    }
    if (u.pathname.includes("surfaces.frameRead")) {
      // Streamed batches answer 200 and carry an error item in the body.
      const body = await res.text().catch(() => "");
      if (/"error":\s*\{\s*"json"/.test(body))
        state.failedReads.push(`error item ${u.pathname}`);
    }
  });
  page.on("requestfailed", (req) => {
    const u = new URL(req.url());
    // our own aborts are already in state.violations
    if (
      u.pathname.includes("/trpc/") &&
      !/Aborted|aborted/.test(req.failure()?.errorText ?? "")
    ) {
      state.failedReads.push(`failed ${u.pathname}`);
    }
  });
}

async function signIn(browser, config, creds, allowed) {
  const t0 = Date.now();
  let context;
  let step = "open";
  try {
    context = await browser.newContext({ serviceWorkers: "block" });
    const state = { violations: [], failedReads: [], signingIn: true };
    await guardContext(context, allowed, state);
    const page = await context.newPage();
    step = "load /login";
    await page.goto(new URL("/login", config.pod).href, { timeout: 60000 });
    step = "fill the form";
    await page.fill('input[name="identifier"]', creds.email);
    await page.fill('input[name="password"]', creds.password);
    step = "submit";
    await Promise.all([
      page.waitForURL((u) => !u.pathname.startsWith("/login"), {
        timeout: 60000,
      }),
      page.click('button[type="submit"]'),
    ]);
    const storageState = await context.storageState();
    return { status: "ok", ms: Date.now() - t0, storageState };
  } catch {
    // Never print or store the error message: Playwright's include fill("<value>").
    return {
      status: "error",
      ms: Date.now() - t0,
      error: `sign-in failed at step: ${step}`,
    };
  } finally {
    await context?.close().catch(() => {});
  }
}

/** Collect secondary facts from the page's resource timing. */
function factsScript() {
  const res = performance.getEntriesByType("resource");
  const nav = performance.getEntriesByType("navigation")[0];
  const reads = res.filter((e) => e.name.includes("surfaces.frameRead"));
  const trpc = res.filter((e) => e.name.includes("/trpc/"));
  const max = (l) =>
    l.length ? Math.round(Math.max(...l.map((e) => e.duration))) : null;
  return {
    firstByteMs: nav ? Math.round(nav.responseStart) : null,
    requests: res.length,
    reads: reads.length,
    slowestReadMs: max(reads),
    slowestTrpcMs: max(trpc),
    lastReadEndMs: reads.length
      ? Math.round(Math.max(...reads.map((e) => e.responseEnd)))
      : null,
  };
}

const POLL_MS = 100;
const SETTLE_MS = 200;

/** Where the page is: a redirect to /login or away from the route is an error. */
function wrongPlace(pathname, expectedPath) {
  if (pathname.startsWith("/login")) return "redirected to /login";
  if (!pathname.startsWith(expectedPath)) return `ended on ${pathname}`;
  return null;
}

async function waitForSignal(page, pageCfg, ctl) {
  const { signal } = pageCfg;
  const expectedPath = new URL(pageCfg.url).pathname;
  const sleep = () => page.waitForTimeout(POLL_MS);
  if (signal.kind === "aria-busy-gone") {
    let firstTrue = null;
    while (!ctl.stopped) {
      const r = await page.evaluate((sel) => {
        const pathname = location.pathname;
        const main = document.querySelector("main");
        if (!main) return { pathname, done: false };
        const alert = main.querySelector('[role="alert"]');
        if (alert)
          return {
            pathname,
            error: alert.textContent?.trim().slice(0, 300) || "(alert)",
          };
        const busy = main.querySelector('[aria-busy="true"]');
        const content = main.querySelector(sel);
        return { pathname, done: !busy && !!content, at: performance.now() };
      }, signal.contentSelector);
      const lost = wrongPlace(r.pathname, expectedPath);
      if (lost) return { status: "error", error: lost };
      if (r.error) return { status: "error", error: r.error };
      if (!r.done) firstTrue = null;
      else if (firstTrue === null) firstTrue = { at: r.at, seen: Date.now() };
      else if (Date.now() - firstTrue.seen >= SETTLE_MS) {
        return { status: "ok", ms: Math.round(firstTrue.at) };
      }
      await sleep();
    }
    return { status: "timeout" };
  }
  if (signal.kind === "last-frame-read") {
    let quietSince = Date.now();
    let seen = -1;
    while (!ctl.stopped) {
      const s = await page.evaluate(() => ({
        pathname: location.pathname,
        mounted: window.__pt?.mounted ?? null,
        reads: performance
          .getEntriesByType("resource")
          .filter((e) => e.name.includes("surfaces.frameRead")).length,
      }));
      const lost = wrongPlace(s.pathname, expectedPath);
      if (lost) return { status: "error", error: lost };
      if (s.reads !== seen || ctl.inflight > 0) {
        seen = s.reads;
        quietSince = Date.now();
      }
      if (
        s.mounted !== null &&
        ctl.inflight === 0 &&
        Date.now() - quietSince >= 1000
      ) {
        const f = await page.evaluate(factsScript);
        if (!f.reads)
          return {
            status: "no-signal",
            error: "frame mounted, no frameRead seen",
          };
        return { status: "ok", ms: f.lastReadEndMs };
      }
      await sleep();
    }
    return { status: "timeout" };
  }
  return { status: "no-signal", error: `unknown signal kind ${signal.kind}` };
}

/** ONE deadline per page run: page.evaluate has none of its own. */
function withDeadline(promise, ms, ctl) {
  let timer;
  const deadline = new Promise((resolve) => {
    timer = setTimeout(() => {
      ctl.stopped = true;
      resolve({ status: "timeout" });
    }, ms);
  });
  return Promise.race([promise, deadline]).finally(() => clearTimeout(timer));
}

async function measureOnce(browser, config, pageCfg, storageState, allowed) {
  let context;
  const state = { violations: [], failedReads: [], signingIn: false };
  const ctl = { inflight: 0, stopped: false };
  let out;
  try {
    context = await browser.newContext({
      storageState,
      serviceWorkers: "block",
    });
    await guardContext(context, allowed, state);
    const msg = pageCfg.signal.mountedMessage ?? "synap:mounted";
    await context.addInitScript((m) => {
      // 250 entries is the default; the HTML page makes more reads than that.
      performance.setResourceTimingBufferSize(5000);
      window.__pt = { mounted: null };
      window.addEventListener("message", (e) => {
        const d = e.data;
        if (d === m || (d && d.type === m))
          window.__pt.mounted = performance.now();
      });
    }, msg);
    const page = await context.newPage();
    watchReads(page, state);
    const isRead = (r) => r.url().includes("surfaces.frameRead");
    page.on("request", (r) => isRead(r) && ctl.inflight++);
    page.on("requestfinished", (r) => isRead(r) && ctl.inflight--);
    page.on("requestfailed", (r) => isRead(r) && ctl.inflight--);
    pageCfg.url = new URL(routeFor(pageCfg, config.refs), config.pod).href;
    out = await withDeadline(
      (async () => {
        const resp = await page.goto(pageCfg.url, {
          timeout: pageCfg.timeoutMs,
          waitUntil: "commit",
        });
        if (resp && resp.status() >= 400) {
          return { status: "error", error: `HTTP ${resp.status()}` };
        }
        const r = await waitForSignal(page, pageCfg, ctl);
        r.facts = await page.evaluate(factsScript).catch(() => null);
        return r;
      })(),
      pageCfg.timeoutMs,
      ctl
    );
  } catch (err) {
    // goto timeouts count as timeouts; anything else is this run's error.
    out = /Timeout/i.test(String(err?.message))
      ? { status: "timeout" }
      : {
          status: "error",
          error: String(err?.message).split("\n")[0].slice(0, 200),
        };
  } finally {
    ctl.stopped = true;
    await context?.close().catch(() => {});
  }
  const problems = [
    ...state.violations,
    ...state.failedReads.map((r) => `failed read ${r}`),
  ];
  if (problems.length)
    out = { status: "error", error: problems.slice(0, 3).join("; ") };
  return out;
}

function seriesPath(config) {
  return join(
    homedir(),
    "wt",
    "perf",
    `pages-${new URL(config.pod).hostname}.json`
  );
}

function readSeries(path) {
  if (!existsSync(path)) return { series: {}, signIn: [] };
  const raw = JSON.parse(readFileSync(path, "utf8"));
  return { series: raw.series ?? {}, signIn: raw.signIn ?? [] };
}

function writeSeries(path, config, stored, tonight, signInRow) {
  const series = { ...stored.series };
  for (const [key, entry] of Object.entries(tonight)) {
    const rest = (series[key] ?? []).filter((e) => e.night !== entry.night);
    series[key] = [...rest, entry].slice(-KEEP_NIGHTS);
  }
  const signIn = [
    ...stored.signIn.filter((r) => r.night !== signInRow.night),
    signInRow,
  ].slice(-KEEP_NIGHTS);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(
    path,
    JSON.stringify({ pod: config.pod, series, signIn }, null, 2) + "\n"
  );
}

async function main() {
  const argv = process.argv.slice(2);
  const cfgPath = argv.includes("--config")
    ? argv[argv.indexOf("--config") + 1]
    : join(HERE, "config.json");
  const config = JSON.parse(readFileSync(cfgPath, "utf8"));
  const { allowed } = validateConfig(config);
  const creds = readCredentials();

  let chromium;
  try {
    ({ chromium } = await import("playwright-core"));
  } catch {
    throw new Error(
      "playwright-core is not installed here; run this on the devbox (it has it and a chromium)"
    );
  }
  const browser = await chromium.launch();
  const night = nightOf();
  const load1 = loadavg()[0];
  const noisy = load1 > cpus().length;
  try {
    const login = await signIn(browser, config, creds, allowed);
    const signInRow = { night, status: login.status, ms: login.ms };
    console.log(
      `sign-in: ${login.status} ${login.ms} ms${login.error ? `\n${login.error}` : ""}`
    );
    if (login.status !== "ok") {
      const path = seriesPath(config);
      writeSeries(path, config, readSeries(path), {}, signInRow);
      process.exitCode = 1;
      return;
    }
    const tonight = {};
    for (const pageCfg of config.pages) {
      const key = `${pageCfg.key}.${pageCfg.variant}`;
      const runs = [];
      for (let i = 0; i < config.runs; i++) {
        runs.push(
          await measureOnce(
            browser,
            config,
            pageCfg,
            login.storageState,
            allowed
          )
        );
      }
      const verdict = nightFromRuns(
        runs.map((r) => ({ status: r.status, ms: r.ms }))
      );
      tonight[key] = {
        night,
        ...verdict,
        noisy,
        loadAvg: Number(load1.toFixed(2)),
        runs: runs.map((r) => ({
          status: r.status,
          ms: r.ms ?? null,
          error: r.error,
        })),
        facts: runs.find((r) => r.facts)?.facts ?? null,
      };
      console.log(
        `${key}: ${verdict.status} ${verdict.medianMs ?? "-"} ms  runs=${runs.map((r) => r.ms ?? r.status).join(",")}`
      );
    }
    const path = seriesPath(config);
    const stored = readSeries(path);
    const results = evaluate(stored.series, tonight);
    writeSeries(path, config, stored, tonight, signInRow);
    console.log(
      `\nseries written: ${path}${noisy ? "  (noisy night: load above core count)" : ""}`
    );
    console.log("DRY RUN: nothing is filed, nothing is posted. The rule says:");
    for (const r of results) {
      const verb = r.verdict.startsWith("file-") ? "WOULD FILE" : r.verdict;
      console.log(`  ${r.key}: ${verb} ${JSON.stringify(r)}`);
    }
  } finally {
    await browser.close();
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch((err) => {
    console.error(`page-timing: ${err.message}`);
    process.exit(1);
  });
}
