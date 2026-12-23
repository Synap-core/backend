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
 * request other than the sign-in is aborted and the run records it as an error.
 * Any URL outside the config's allowlist is aborted the same way.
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

export function loadEnvFile(path) {
  const out = {};
  if (!existsSync(path)) return out;
  for (const line of readFileSync(path, "utf8").split("\n")) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/.exec(line);
    if (m) out[m[1]] = m[2].replace(/^(["'])(.*)\1$/, "$2");
  }
  return out;
}

export function readCredentials(env = process.env) {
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

export function validateConfig(config) {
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

export function routeFor(page, refs) {
  return page.route.replace(/\{(\w+)\}/g, (_, k) => {
    if (!(k in refs)) throw new Error(`route ${page.route} needs refs.${k}`);
    return encodeURIComponent(refs[k]).replace(/%2C/g, ",");
  });
}

/** Paris calendar day, so a 04:30 run and a re-run the same morning are one night. */
export function nightOf(date = new Date()) {
  return date.toLocaleDateString("sv-SE", { timeZone: "Europe/Paris" });
}

/** Median of the ok runs when at least 2 of 3 are ok; else the dominant failure. */
export function nightFromRuns(runs) {
  const ok = runs.filter((r) => r.status === "ok").map((r) => r.ms);
  if (ok.length >= 2 || (runs.length === 1 && ok.length === 1)) {
    return { status: "ok", medianMs: Math.round(median(ok)) };
  }
  const order = ["error", "timeout", "no-signal"];
  const fails = runs.filter((r) => r.status !== "ok").map((r) => r.status);
  const status = order.find((s) => fails.includes(s)) ?? "error";
  return { status, medianMs: null };
}

function guardRequests(context, allowed, state) {
  return context.route("**/*", (route) => {
    const req = route.request();
    const url = req.url();
    if (/^(data|blob|about):/.test(url)) return route.continue();
    const origin = new URL(url).origin;
    if (!allowed.includes(origin)) {
      state.violations.push(`blocked url outside allowlist: ${url}`);
      return route.abort();
    }
    if (req.method() !== "GET" && !state.signingIn) {
      state.violations.push(`refused ${req.method()} ${url}`);
      return route.abort();
    }
    return route.continue();
  });
}

async function signIn(browser, config, creds, allowed) {
  const context = await browser.newContext();
  const state = { violations: [], signingIn: true };
  await guardRequests(context, allowed, state);
  const page = await context.newPage();
  const t0 = Date.now();
  try {
    await page.goto(new URL("/login", config.pod).href, { timeout: 60000 });
    await page.fill('input[name="identifier"]', creds.email);
    await page.fill('input[name="password"]', creds.password);
    await Promise.all([
      page.waitForURL((u) => !u.pathname.startsWith("/login"), {
        timeout: 60000,
      }),
      page.click('button[type="submit"]'),
    ]);
  } catch (err) {
    const text = await page
      .locator("body")
      .innerText()
      .catch(() => "");
    await context.close();
    return {
      status: "error",
      ms: Date.now() - t0,
      error: `${err.message}\n${text.slice(0, 300)}`,
    };
  }
  const storageState = await context.storageState();
  await context.close();
  return { status: "ok", ms: Date.now() - t0, storageState };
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

async function waitForSignal(page, signal, timeoutMs, inflight) {
  const deadline = Date.now() + timeoutMs;
  if (signal.kind === "aria-busy-gone") {
    for (;;) {
      const r = await page.evaluate((sel) => {
        const main = document.querySelector("main");
        if (!main) return { done: false };
        const alert = main.querySelector('[role="alert"]');
        if (alert)
          return {
            error: alert.textContent?.trim().slice(0, 300) || "(alert)",
          };
        const busy = main.querySelector('[aria-busy="true"]');
        const content = document.querySelector(sel);
        return busy || !content
          ? { done: false }
          : { done: true, ms: performance.now() };
      }, signal.contentSelector);
      if (r.error) return { status: "error", error: r.error };
      if (r.done) return { status: "ok", ms: Math.round(r.ms) };
      if (Date.now() > deadline) return { status: "timeout" };
      await page.waitForTimeout(POLL_MS);
    }
  }
  if (signal.kind === "last-frame-read") {
    let quietSince = Date.now();
    let seen = -1;
    for (;;) {
      const s = await page.evaluate(() => ({
        mounted: window.__pt?.mounted ?? null,
        reads: performance
          .getEntriesByType("resource")
          .filter((e) => e.name.includes("surfaces.frameRead")).length,
      }));
      if (s.reads !== seen || inflight.n > 0) {
        seen = s.reads;
        quietSince = Date.now();
      }
      if (
        s.mounted !== null &&
        inflight.n === 0 &&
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
      if (Date.now() > deadline) return { status: "timeout" };
      await page.waitForTimeout(POLL_MS);
    }
  }
  return { status: "no-signal", error: `unknown signal kind ${signal.kind}` };
}

async function measureOnce(browser, config, pageCfg, storageState, allowed) {
  const context = await browser.newContext({ storageState });
  const state = { violations: [], signingIn: false };
  await guardRequests(context, allowed, state);
  const msg = pageCfg.signal.mountedMessage ?? "synap:mounted";
  await context.addInitScript((m) => {
    window.__pt = { mounted: null };
    window.addEventListener("message", (e) => {
      const d = e.data;
      if (d === m || (d && d.type === m))
        window.__pt.mounted = performance.now();
    });
  }, msg);
  const page = await context.newPage();
  const inflight = { n: 0 };
  const isRead = (r) => r.url().includes("surfaces.frameRead");
  page.on("request", (r) => isRead(r) && inflight.n++);
  page.on("requestfinished", (r) => isRead(r) && inflight.n--);
  page.on("requestfailed", (r) => isRead(r) && inflight.n--);
  const url = new URL(routeFor(pageCfg, config.refs), config.pod).href;
  let out;
  try {
    const resp = await page.goto(url, {
      timeout: pageCfg.timeoutMs,
      waitUntil: "commit",
    });
    if (resp && resp.status() >= 400) {
      const text = await page
        .locator("body")
        .innerText()
        .catch(() => "");
      out = {
        status: "error",
        error: `HTTP ${resp.status()}: ${text.slice(0, 300)}`,
      };
    } else {
      out = await waitForSignal(
        page,
        pageCfg.signal,
        pageCfg.timeoutMs,
        inflight
      );
      out.facts = await page.evaluate(factsScript).catch(() => null);
    }
  } catch (err) {
    out = /Timeout/i.test(err.message)
      ? { status: "timeout" }
      : { status: "error", error: err.message.slice(0, 300) };
  }
  if (state.violations.length) {
    out = { status: "error", error: state.violations.join("; ") };
  }
  await context.close();
  return out;
}

export function seriesPath(config, dir = join(homedir(), "wt", "perf")) {
  return join(dir, `pages-${new URL(config.pod).hostname}.json`);
}

export function readSeries(path) {
  if (!existsSync(path)) return { series: {}, signIn: [] };
  const raw = JSON.parse(readFileSync(path, "utf8"));
  return { series: raw.series ?? {}, signIn: raw.signIn ?? [] };
}

export function writeSeries(path, config, stored, tonight, signInRow) {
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
