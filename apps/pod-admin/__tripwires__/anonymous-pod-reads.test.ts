/**
 * TRIPWIRE: a cookie-less pod read can never be shipped that the pod's session
 * gate will 401.
 *
 * Every pod `/trpc/*` call needs a Kratos session unless the procedure is on
 * the gate's allowlist (`PUBLIC_TRPC_PROCEDURES` / `PUBLIC_TRPC_NAMESPACES`,
 * apps/api/src/trpc-session-gate.ts). `consoleTheme.get` was a
 * `publicProcedure` that was NOT on it: pod-admin's cookie-less read got a 401
 * on a real pod and the theme never applied, while every local test (a stand-in
 * pod with no gate) passed. So:
 *
 *  - the ONLY cookie-less door is `callPodQueryAnonymous("<literal>")`
 *    (lib/pod-trpc.ts); every literal passed to it must be (a) on the gate's
 *    allowlist, parsed from the gate's own source, and (b) declared with
 *    `publicProcedure` in its router (found through packages/api/src/root.ts);
 *  - no source outside lib/pod-trpc.ts may call the cookie-bearing helpers
 *    (`callPodQuery` / `callPodMutation`) with an empty `new Headers()`, which
 *    is how the old bug was written;
 *  - non-vacuity: the scan must find the known `consoleTheme.get` call.
 *
 * The api side (`apps/api/src/trpc-session-gate.test.ts`) already proves the
 * gate answers `consoleTheme.get` with no session; this file covers the other
 * direction (what pod-admin asks for), so that test is not repeated here.
 * Out of scope: Kratos REST, `/api/hub/*` and the raw `/trpc/...` fetches in
 * lib/kratos.ts (all carry `podCallerHeaders(incoming)`, the person's cookie).
 */

import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { stripComments } from "../../../scripts/strip-comments.mjs";

const APP_ROOT = join(fileURLToPath(new URL(".", import.meta.url)), "..");
const API = join(APP_ROOT, "../../packages/api/src");
const GATE = join(APP_ROOT, "../api/src/trpc-session-gate.ts");
const HOME = "lib/pod-trpc.ts";

const SKIP_DIRS = new Set([
  "node_modules",
  ".next",
  "__tripwires__",
  "coverage",
  "dist",
]);

function sources(dir = APP_ROOT, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) {
      if (!SKIP_DIRS.has(name)) sources(full, out);
    } else if (/\.(ts|tsx)$/.test(name) && !/\.test\.tsx?$/.test(name)) {
      out.push(full);
    }
  }
  return out;
}

const rel = (f: string) => relative(APP_ROOT, f).split(sep).join("/");
const strings = (s: string) =>
  [...s.matchAll(/["'`]([^"'`]+)["'`]/g)].map((m) => m[1]);

// ── the gate's allowlist ────────────────────────────────────────────────────

export function parseGate(src: string): {
  procedures: Set<string>;
  namespaces: string[];
} {
  const code = stripComments(src, "ts");
  const ns = code.match(/PUBLIC_TRPC_NAMESPACES\s*=\s*\[([^\]]*)\]/);
  const procs = code.match(
    /PUBLIC_TRPC_PROCEDURES[^=]*=\s*new Set\(\[([^\]]*)\]/
  );
  if (!ns || !procs) throw new Error("the gate's allowlist was not found");
  return { procedures: new Set(strings(procs[1])), namespaces: strings(ns[1]) };
}

export function onAllowlist(
  gate: ReturnType<typeof parseGate>,
  procedure: string
): boolean {
  return (
    gate.procedures.has(procedure) ||
    gate.namespaces.some((n) => procedure.startsWith(`${n}.`))
  );
}

// ── the router side ─────────────────────────────────────────────────────────

/** Whether `<router>.<proc>` is declared `publicProcedure`; else why not. */
export function declaredPublic(
  procedure: string,
  rootSrc: string,
  readRouter: (file: string) => string
): { ok: true } | { ok: false; why: string } {
  const parts = procedure.split(".");
  if (parts.length !== 2)
    return { ok: false, why: "is not <router>.<procedure>" };
  const [ns, proc] = parts;
  const root = stripComments(rootSrc, "ts");
  const binding = root.match(new RegExp(`\\b${ns}\\s*:\\s*(\\w+)\\s*,`))?.[1];
  if (!binding) return { ok: false, why: `has no router "${ns}" in root.ts` };
  const file = root.match(
    new RegExp(
      `import\\s*\\{[^}]*\\b${binding}\\b[^}]*\\}\\s*from\\s*"([^"]+)"`
    )
  )?.[1];
  if (!file) return { ok: false, why: `${binding} is not imported in root.ts` };
  const router = stripComments(
    readRouter(file.replace(/^\.\//, "").replace(/\.js$/, ".ts")),
    "ts"
  );
  const decl = router.match(
    new RegExp(`\\b${binding}\\s*=\\s*router\\(\\{([\\s\\S]*)$`)
  );
  if (!decl) return { ok: false, why: `${binding} = router({...} not found` };
  const kind = decl[1].match(new RegExp(`\\b${proc}\\s*:\\s*(\\w+)`))?.[1];
  if (!kind) return { ok: false, why: `${ns} has no procedure "${proc}"` };
  return kind === "publicProcedure"
    ? { ok: true }
    : { ok: false, why: `is ${kind}, not publicProcedure` };
}

// ── what pod-admin calls ────────────────────────────────────────────────────

const ANON =
  /\bcallPodQueryAnonymous\s*(?:<[^()]*?>)?\s*\(\s*(["'`])([^"'`]*)\1/g;
const ANON_ANY = /\bcallPodQueryAnonymous\s*(?:<[^()]*?>)?\s*\(/g;

export function anonymousLiterals(src: string): string[] {
  return [...stripComments(src, "ts").matchAll(ANON)].map((m) => m[2]);
}

/** Calls to `callPodQueryAnonymous` whose first argument is not a literal. */
export function anonymousNonLiteralCalls(src: string): number {
  const code = stripComments(src, "ts");
  return [...code.matchAll(ANON_ANY)].length - anonymousLiterals(src).length;
}

/** Calls of the cookie-bearing helpers whose arguments hold `new Headers()`. */
export function emptyHeaderCalls(src: string): string[] {
  const code = stripComments(src, "ts");
  const bad: string[] = [];
  for (const m of code.matchAll(
    /\bcallPod(?:Query|Mutation)\b\s*(?:<[^()]*?>)?\s*\(/g
  )) {
    let depth = 1;
    let i = m.index! + m[0].length;
    const start = i;
    for (; i < code.length && depth > 0; i++) {
      if (code[i] === "(") depth++;
      else if (code[i] === ")") depth--;
    }
    if (/\bnew\s+Headers\s*\(\s*\)/.test(code.slice(start, i)))
      bad.push(code.slice(m.index!, i).replace(/\s+/g, " ").slice(0, 80));
  }
  return bad;
}

const files = sources().filter((f) => rel(f) !== HOME);
const gate = parseGate(readFileSync(GATE, "utf8"));
const rootSrc = readFileSync(join(API, "root.ts"), "utf8");
const readRouter = (f: string) => readFileSync(join(API, f), "utf8");

const found = files.flatMap((f) =>
  anonymousLiterals(readFileSync(f, "utf8")).map((p) => ({ file: rel(f), p }))
);

describe("cookie-less pod reads", () => {
  it("non-vacuity: the scan finds the known consoleTheme.get call", () => {
    expect(found).toContainEqual({
      file: "lib/theme-source.ts",
      p: "consoleTheme.get",
    });
    expect(gate.procedures.size).toBeGreaterThan(1);
    expect(gate.namespaces).toContain("setup");
  });

  it.each(found.map((f) => [f.file, f.p]))(
    "%s: %s is on the session gate's allowlist",
    (_file, p) => {
      expect(
        onAllowlist(gate, p),
        `${p} is not in PUBLIC_TRPC_PROCEDURES / PUBLIC_TRPC_NAMESPACES (apps/api/src/trpc-session-gate.ts): the real pod answers a cookie-less call to it 401`
      ).toBe(true);
    }
  );

  it.each(found.map((f) => [f.file, f.p]))(
    "%s: %s is a publicProcedure in its router",
    (_file, p) => {
      const r = declaredPublic(p, rootSrc, readRouter);
      expect(r.ok ? "ok" : `${p} ${r.why}`).toBe("ok");
    }
  );

  it("callPodQueryAnonymous is only ever given a string literal", () => {
    const bad = files.filter(
      (f) => anonymousNonLiteralCalls(readFileSync(f, "utf8")) > 0
    );
    expect(bad.map(rel)).toEqual([]);
  });

  it("no source but lib/pod-trpc.ts calls a cookie-bearing helper with an empty new Headers()", () => {
    const bad = files.flatMap((f) =>
      emptyHeaderCalls(readFileSync(f, "utf8")).map((c) => `${rel(f)}: ${c}`)
    );
    expect(bad, "use callPodQueryAnonymous (lib/pod-trpc.ts)").toEqual([]);
  });
});

describe("the scan itself (synthetic)", () => {
  const g = parseGate(
    'export const PUBLIC_TRPC_NAMESPACES = ["setup"] as const;\n' +
      "export const PUBLIC_TRPC_PROCEDURES: ReadonlySet<string> = new Set([\n" +
      '  "health.alive", // "x.y"\n]);'
  );
  const root =
    'import { aRouter } from "./routers/a.js";\nrouter({\n  a: aRouter,\n});';
  const routerA = (kind: string) =>
    `export const aRouter = router({\n  get: ${kind}.query(x),\n  other: podAdminProcedure.query(y),\n});`;

  it("a procedure missing from the allowlist is refused; a namespace is allowed", () => {
    expect(onAllowlist(g, "consoleTheme.get")).toBe(false);
    expect(onAllowlist(g, "x.y")).toBe(false);
    expect(onAllowlist(g, "health.alive")).toBe(true);
    expect(onAllowlist(g, "setup.status")).toBe(true);
  });

  it("a router procedure is public only when declared publicProcedure", () => {
    expect(
      declaredPublic("a.get", root, () => routerA("publicProcedure"))
    ).toEqual({ ok: true });
    expect(
      declaredPublic("a.get", root, () => routerA("protectedProcedure")).ok
    ).toBe(false);
    expect(
      declaredPublic("a.other", root, () => routerA("publicProcedure")).ok
    ).toBe(false);
    expect(
      declaredPublic("a.nope", root, () => routerA("publicProcedure")).ok
    ).toBe(false);
    expect(
      declaredPublic("b.get", root, () => routerA("publicProcedure")).ok
    ).toBe(false);
  });

  it("finds literals, non-literals and the empty-headers shape, ignoring comments", () => {
    expect(
      anonymousLiterals(
        'callPodQueryAnonymous<T>("a.b"); // callPodQueryAnonymous("c.d")'
      )
    ).toEqual(["a.b"]);
    expect(anonymousNonLiteralCalls("callPodQueryAnonymous(name)")).toBe(1);
    expect(
      emptyHeaderCalls('callPodQuery<T>("a.b", undefined, new Headers())')
    ).toHaveLength(1);
    expect(emptyHeaderCalls('callPodQuery("a.b", undefined, h)')).toHaveLength(
      0
    );
  });
});
