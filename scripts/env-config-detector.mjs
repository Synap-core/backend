/**
 * env-config-detector.mjs — counts BEHAVIOUR read from environment variables.
 *
 * The rule (founder, 29 Nov 2026, split-workers audit): "I do not like
 * configurations directly on environment variables; I want everything
 * configurable without reloading the backend." Product behaviour (models,
 * limits, timeouts, flags, strategies) lives in `pod_settings`, read at
 * runtime with the env as a FLOOR; the env keeps only what a running process
 * cannot change about itself: secrets, infrastructure endpoints, deploy
 * topology, the runtime's own markers. The tripwire
 * `env-config.tripwire.test.ts` ratchets the rest per file and per name.
 *
 * WHAT IT READS: the TypeScript AST of each file (comments never count).
 * An env READ is any of:
 *  - `process.env.NAME`, `process.env["NAME"]`, `"NAME" in process.env`,
 *    `const { NAME } = process.env` (a `...rest` there is `<dynamic>`), with
 *    `process.env` also spelled `process?.env`, `process["env"]`,
 *    `globalThis.process.env` or a local bound by `const { env } = process`;
 *  - the same on an ENV ALIAS: a parameter whose default is `process.env`,
 *    a parameter typed `...ProcessEnv`, a parameter named `env` typed
 *    `Record<string, string | undefined>` (the injectable-env convention:
 *    `fn(env = process.env)` then `env.NAME`), or `const e = process.env`;
 *  - `process.env[expr]`: `expr` is resolved inside the file (a literal, a
 *    const, a const object's property, every value of a const object or
 *    array it indexes or iterates, a `.map((n) => ...)` over a const array).
 *    What does not resolve counts as `<dynamic>`, so hiding a name never
 *    hides the read; `Object.keys|values|entries(process.env)` is
 *    `<dynamic>` too;
 *  - a call of an ENV HELPER: a function that indexes the env with one of its
 *    own parameters (`intFromEnv(name)`, `positiveIntEnv(name)`,
 *    `budget(key)`, `envInt(env, name)`), or forwards one to another helper;
 *    each call counts the name it passes, the helper's own read counts
 *    nothing. Helpers are DERIVED, never listed; a helper exported (by
 *    modifier or by `export { f as g }`) is followed into every scanned file
 *    that imports it by name (`envInt` of `@synap/shared-utils` today), and
 *    the tripwire pins the set of exported helpers, so a new one is reviewed.
 * Plain writes (`process.env.X = ...`, `delete process.env.X`) are not reads;
 * `||=`, `??=` and `+=` are (they read the value first).
 *
 * WHAT COUNTS: a read whose name is in no ALLOW class below, or `<dynamic>`.
 * The classes are what STAYS in the env, each with its reason:
 *  - schema-infra (DERIVED from deploy/env.schema): every key typed
 *    token / url / origin / httpsurl / host / email, or flagged secret /
 *    managed / pin / immutable: a secret, an endpoint, an identity or a
 *    value owned by `synap install` / `synap update`;
 *  - runtime-floor (DERIVED from the code): the names a runtime setting
 *    already resolves `pod setting -> env -> code default` (RUNTIME_DOORS):
 *    the env read there IS the floor the migration keeps;
 *  - the explicit name classes in ALLOW_CLASSES (secrets and endpoints the
 *    schema does not list, host paths and identity, deploy topology, the OS
 *    environment of child processes, the Node runtime, observability, release
 *    identity, security floors, one-shot boot switches, CLI arguments), one
 *    reason per class; the tripwire turns a name read nowhere, listed twice
 *    or already schema-infra RED, so the list cannot rot.
 *
 * DOES NOT SEE (stated, measured 2026-11-29 at main b502b3c9; a review
 * grepped each form and found none in the scanned code today):
 *  - a whole `process.env` handed to a function under a parameter that is
 *    not an alias (another name, `NodeJS.Dict`, a destructured parameter, a
 *    class field): every receiver today is typed `ProcessEnv` or named `env`
 *    and typed `Record<string, string | undefined>`;
 *  - a helper that is a class method or an object property: its own read is
 *    `<dynamic>` and its calls count nothing (in a file with no `<dynamic>`
 *    ceiling the new read is red; in `openai-compat.ts`, which has one, a new
 *    one could hide);
 *  - a helper imported under a namespace (`import * as u`) or as a default
 *    import (a default-exported helper still shows in the exported set);
 *  - `{ ...process.env }` (the copy handed to a child process), not counted;
 *  - a nearer `const` does not shadow an outer function's parameter of the
 *    same name; a key list imported from another file makes
 *    `process.env[KEY]` `<dynamic>` (a pure refactor can turn it red);
 *  - a name read from a config object (`config.ai.model`) counts once where
 *    `packages/core/src/config.ts` reads it, never at the use site; a value
 *    the code caches at boot is counted like a value read per call (the
 *    inventory document says which is which).
 * A dynamic read counts once per name it resolves to. Granularity is the
 * (file, name) count: one read swapped for another of the same name in the
 * same file at a flat count stays green.
 *
 * Self-contained apart from `typescript` (node: imports otherwise).
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";

/**
 * Where the pod's runtime code lives, relative to the backend root:
 * `packages/<name>/src` and `apps/<name>/src`, DERIVED by listing both
 * folders: a package or app joins the scan by existing. Today that is 26
 * packages and `apps/api/src`; `apps/pod-admin` has no `src` (a Next app with
 * its own build-time env, out of scope here), nor do `packages/*\/scripts`
 * (operator scripts outside the runtime). Only `.ts`/`.tsx` files are read.
 */
export const EXCLUDED_PACKAGES = {
  "test-e2e":
    "the end-to-end test harness: it sets env for the pod it starts, it is not the pod",
};

export function listRoots(repo) {
  const roots = [];
  for (const top of ["packages", "apps"]) {
    const dir = join(repo, top);
    if (!existsSync(dir)) continue;
    for (const e of readdirSync(dir, { withFileTypes: true }))
      if (
        e.isDirectory() &&
        !(top === "packages" && Object.hasOwn(EXCLUDED_PACKAGES, e.name)) &&
        existsSync(join(dir, e.name, "src"))
      )
        roots.push(`${top}/${e.name}/src`);
  }
  return roots.sort();
}

const SKIP_DIRS = new Set([
  "node_modules",
  "dist",
  "build",
  "coverage",
  "__tests__",
  "__tripwires__",
  "__fixtures__",
  "__mocks__",
  "fixtures",
  "testing",
]);
const SKIP_FILE_RE = /\.(test|spec|stories)\.tsx?$|\.d\.ts$|\.generated\.ts$/;

/** The schema rule for schema-infra: these types and flags STAY in the env. */
export const SCHEMA_INFRA_TYPES = [
  "token",
  "url",
  "origin",
  "httpsurl",
  "host",
  "email",
];
export const SCHEMA_INFRA_FLAGS = ["secret", "managed", "pin", "immutable"];

/**
 * runtime-floor: a const array of env names that a runtime setting resolves
 * `pod setting -> env -> default`. Its names are read from the file's AST.
 * The generic settings reader joins here when it lands.
 */
export const RUNTIME_DOORS = [
  {
    file: "apps/api/src/middleware/rate-limit-classes.ts",
    constName: "RATE_LIMIT_BUDGET_KEYS",
    why: "rate limits: pod_settings.rateLimits wins, then the env, then the code (applied at once, polled every 30 s elsewhere)",
  },
];

/**
 * Names that STAY in the env and are not derivable from env.schema. One
 * reason per class; a name read nowhere, or already schema-infra, is RED
 * (tripwire), so the list cannot rot or double up. When in doubt a name is
 * NOT listed: counting never blocks existing code (its ceiling holds it), it
 * only stops a new read. A class with `paths` allows its names only there.
 */
export const ALLOW_CLASSES = {
  secret: {
    why: "a secret or a credential (or the public half of a credential pair): it never sits in a database row a pod admin can read",
    names: [
      "APIFY_API_TOKEN",
      "APOLLO_API_KEY",
      "CP_RELAY_KEY",
      "DATADOG_API_KEY",
      "EXPO_ACCESS_TOKEN",
      "FORMS_CAPTCHA_SECRET",
      "FORMS_CAPTCHA_SITE_KEY",
      "GITHUB_CLIENT_ID",
      "GITHUB_CLIENT_SECRET",
      "GOOGLE_CLIENT_ID",
      "GOOGLE_CLIENT_SECRET",
      "INTELLIGENCE_SERVICE_API_KEY",
      "LOCAL_AUTH_TOKEN",
      "LOG_TRANSPORT_AUTH_HEADER",
      "MEM0_API_KEY",
      "MEM0_DB_PASSWORD",
      "MINIO_ACCESS_KEY_ID",
      "MINIO_SECRET_ACCESS_KEY",
      "N8N_WEBHOOK_SECRET",
      "OTEL_EXPORTER_OTLP_HEADERS",
      "R2_ACCESS_KEY_ID",
      "R2_SECRET_ACCESS_KEY",
      "SOURCE_RELAY_KEY",
    ],
  },
  endpoint: {
    why: "where a service the pod depends on answers, or the names the pod answers to: set by compose or install, fixed for the life of the container",
    names: [
      "ALLOWED_ORIGINS",
      "BACKEND_URL",
      "CORS_ORIGINS",
      "CP_URL",
      "DATABASE_URL",
      "FORMS_CAPTCHA_VERIFY_URL",
      "KRATOS_ADMIN_URL",
      "KRATOS_PUBLIC_URL",
      "LANGFLOW_URL",
      "LOG_TRANSPORT_URL",
      "MEM0_API_URL",
      "MINIO_BUCKET",
      "MINIO_BUCKET_NAME",
      "MINIO_ENDPOINT",
      "MINIO_REGION",
      "N8N_WEBHOOK_URL",
      "NANGO_SERVER_URL",
      "OTEL_EXPORTER_OTLP_ENDPOINT",
      "POD_SUBDOMAIN",
      "POD_URL",
      "PUBLIC_BACKEND_URL",
      "R2_ACCOUNT_ID",
      "R2_BUCKET_NAME",
      "R2_PUBLIC_URL",
      "REALTIME_PORT",
      "REALTIME_URL",
      "SERVER_DOMAIN",
      "SYNAP_INSTANCE_URL",
      "TYPESENSE_HOST",
      "TYPESENSE_PORT",
      "TYPESENSE_PROTOCOL",
    ],
  },
  host: {
    why: "a path on the host or the pod's own identity on it, written by install: the process does not choose where it lives",
    names: [
      "LOCAL_STORAGE_DIR",
      "LOOP_TEMPLATES_DIR",
      "POD_ID",
      // What the host does about automatic updates (state/auto-update.json,
      // written by heal). Founder, 11 Dec 2026.
      "SYNAP_AUTO_UPDATE_STATUS_PATH",
      // The folder the root backup loop and the backend share for the backup
      // plan (state/backup-plan: plan.json, base.json; W2a).
      "SYNAP_BACKUP_PLAN_DIR",
      "SYNAP_BACKUP_USAGE_PATH",
      "SYNAP_CLEAN_REQUEST_PATH",
      "SYNAP_CLEAN_RESULT_PATH",
      "SYNAP_LAST_UPDATE_PATH",
      "SYNAP_POD_ID",
      "SYNAP_POD_IDENTITY_ENROLLMENT_FILE",
      "SYNAP_POD_IDENTITY_KEY_FILE",
      "SYNAP_POD_STATE_DIR",
      "SYNAP_RESOURCES_PATH",
      // The folder the backend writes the pod's update setting to, which the
      // host's update policy reads (state/update-setting/updates.json).
      "SYNAP_UPDATE_SETTING_DIR",
    ],
  },
  topology: {
    why: "deploy topology: which process this is, who it runs as, which runtime architecture it starts with and how big its pools are; a setting cannot start, split or resize a container or a pool",
    names: [
      "DB_DIALECT",
      "DB_IDLE_TIMEOUT",
      "DB_POOL_SIZE",
      "LOCAL_MODE",
      "MCP_USER_ID",
      "PGBOSS_POOL_SIZE",
      "PORT",
      "SHARED_POD_MODE",
      "SKILL_RUNNER",
      "SKILL_RUNNER_ISOLATES_PER_PROCESS",
      "SKILL_RUNNER_PROCESSES",
      "SKILL_RUNTIME",
      "STORAGE_PROVIDER",
      "SYNAP_PROCESS_ROLE",
      "SYNAP_SHARED_CLIENT_IP",
    ],
  },
  os: {
    why: "the operating system's environment, read to build a child process's (a shell, git, an editor), never a Synap setting",
    names: [
      "EDITOR",
      "GIT_AUTHOR_EMAIL",
      "GIT_AUTHOR_NAME",
      "GIT_COMMITTER_EMAIL",
      "GIT_COMMITTER_NAME",
      "HOME",
      "LANG",
      "LC_ALL",
      "LC_CTYPE",
      "LOGNAME",
      "NODE_PATH",
      "NPM_CONFIG_PREFIX",
      "PAGER",
      "PATH",
      "SHELL",
      "TEMP",
      "TERM",
      "TMP",
      "TMPDIR",
      "USER",
      "VISUAL",
    ],
  },
  runtime: {
    why: "the Node runtime's own markers, set by the runner, never by an operator",
    names: ["NODE_ENV", "TZ"],
  },
  observability: {
    why: "how the process reports on itself, read when its logger, tracer and metrics are built at boot: an operator's debugging knob, not product behaviour",
    names: [
      "DB_DEBUG",
      "LOG_LEVEL",
      "LOG_TRANSPORT",
      "MEM0_LOG_LEVEL",
      "METRICS_DEFAULT_LABELS",
      "METRICS_ENABLED",
      "METRICS_PREFIX",
      "OTEL_LOG_LEVEL",
      "OTEL_SERVICE_NAME",
      "OTEL_TRACES_ENABLED",
      "PINO_INCLUDE_BASE",
      "PINO_PRETTY",
    ],
  },
  release: {
    why: "what build this is: stamped at image build or by `synap update`, read-only for the process",
    names: [
      "OTEL_SERVICE_VERSION",
      "SYNAP_BUILD_AT",
      "SYNAP_GIT_REPO",
      "SYNAP_GIT_SHA",
    ],
  },
  "security-floor": {
    why: "a trust anchor or an escape hatch only the host's operator sets (signature checks, legacy plaintext, the pod shell, insecure dev transports): a pod admin, or a stolen admin session, must never move it from inside the pod",
    names: [
      "ALLOW_INSECURE_YJS",
      "SKIP_SECRET_VALIDATION",
      "SYNAP_CATALOG_ALLOW_EXPIRED",
      "SYNAP_CATALOG_ENFORCE_SIGNATURE",
      "SYNAP_CATALOG_PUBLIC_KEYS",
      "SYNAP_FIELD_ALLOW_LEGACY_PLAINTEXT",
      "SYNAP_IS_LEGACY_DELEGATION",
      "SYNAP_LOCAL_TERMINAL",
      "SYNAP_MIN_CLI_VERSION",
      "SYNAP_PRESENCE_PROOF",
    ],
  },
  lab: {
    why: "an install-time deployment fact the control plane's cloud-init writes for a standing lab pod (managed in deploy/env.schema): it must NOT be a pod setting, because pod settings are writable through the pod's own doors and an agent write could relax governance (UI loop decisions D1 and B)",
    names: ["SYNAP_LAB_POD"],
  },
  boot: {
    why: "a one-shot instruction to this boot or this migration run (skip or run a step once): meaningless once the process is up",
    names: [
      "SYNAP_MIGRATE_IMPORT_ONLY",
      "SYNAP_SKIP_CONVERSIONS",
      "WORKSPACE_IDENTITY_BACKFILL",
    ],
  },
  cli: {
    why: "the argument list of a one-shot operator command (`src/scripts/*`): the env is how its caller passes arguments",
    paths: /\/src\/scripts\//,
    names: [
      "ACTION",
      "ADMIN_NAME",
      "CREATE_WORKSPACE",
      "LIMIT",
      "USER_EMAIL",
      "USER_NAME",
    ],
  },
};

/** Parse deploy/env.schema into the schema-infra name set and its prefixes. */
export function schemaInfra(repo) {
  const exact = new Set();
  const prefixes = [];
  const all = new Set();
  const path = join(repo, "deploy/env.schema");
  for (const line of readFileSync(path, "utf8").split("\n")) {
    const t = line.trim();
    if (!t || t.startsWith("#")) continue;
    const [key, type = "", flags = "-"] = t.split(/\s+/);
    all.add(key);
    const fl = flags.split(",");
    const infra =
      SCHEMA_INFRA_TYPES.includes(type) ||
      fl.some((f) => SCHEMA_INFRA_FLAGS.includes(f));
    if (!infra) continue;
    if (key.endsWith("*")) prefixes.push(key.slice(0, -1));
    else exact.add(key);
  }
  return { exact, prefixes, keys: all };
}

const unwrap = (n) => {
  while (
    n &&
    (ts.isAsExpression(n) ||
      ts.isSatisfiesExpression?.(n) ||
      ts.isParenthesizedExpression(n) ||
      ts.isTypeAssertionExpression(n) ||
      ts.isNonNullExpression(n))
  )
    n = n.expression;
  return n;
};

/** `process` or `globalThis.process`. */
const isProcess = (n) => {
  n = unwrap(n);
  if (!n) return false;
  if (ts.isIdentifier(n)) return n.text === "process";
  return (
    ts.isPropertyAccessExpression(n) &&
    ts.isIdentifier(n.expression) &&
    n.expression.text === "globalThis" &&
    n.name.text === "process"
  );
};

/** `process.env`, `process?.env`, `process["env"]`, `globalThis.process.env`. */
const isProcessEnv = (n) => {
  n = unwrap(n);
  if (!n) return false;
  if (ts.isPropertyAccessExpression(n))
    return n.name.text === "env" && isProcess(n.expression);
  if (ts.isElementAccessExpression(n)) {
    const a = unwrap(n.argumentExpression);
    return (
      (ts.isStringLiteral(a) || ts.isNoSubstitutionTemplateLiteral(a)) &&
      a.text === "env" &&
      isProcess(n.expression)
    );
  }
  return false;
};

const ITER_METHODS = new Set([
  "map",
  "filter",
  "some",
  "every",
  "forEach",
  "find",
  "flatMap",
]);

const isFn = (n) =>
  ts.isFunctionDeclaration(n) ||
  ts.isFunctionExpression(n) ||
  ts.isArrowFunction(n) ||
  ts.isMethodDeclaration(n) ||
  ts.isConstructorDeclaration(n) ||
  ts.isGetAccessorDeclaration(n) ||
  ts.isSetAccessorDeclaration(n);

/** Is this parameter an env alias (see header)? */
function isAliasParam(p, sf) {
  if (!ts.isIdentifier(p.name)) return false;
  if (p.initializer && isProcessEnv(p.initializer)) return true;
  const type = p.type ? p.type.getText(sf).replace(/\s+/g, "") : "";
  if (/ProcessEnv/.test(type)) return true;
  return (
    p.name.text === "env" &&
    /^(Readonly<)?Record<string,string\|undefined>>?$/.test(type)
  );
}

/** The name of a helper function node (declaration or `const f = () =>`). */
function fnName(fn) {
  if (ts.isFunctionDeclaration(fn) && fn.name) return fn.name.text;
  const p = fn.parent;
  if (p && ts.isVariableDeclaration(p) && ts.isIdentifier(p.name))
    return p.name.text;
  return null;
}

/** Local name -> the names a file exports it under (`export { a as b }`, `export default a`). */
function exportListNames(sf) {
  const out = new Map();
  const push = (local, exported) =>
    out.set(local, [...(out.get(local) ?? []), exported]);
  for (const st of sf.statements) {
    if (
      ts.isExportDeclaration(st) &&
      !st.moduleSpecifier &&
      st.exportClause &&
      ts.isNamedExports(st.exportClause)
    )
      for (const el of st.exportClause.elements)
        push((el.propertyName ?? el.name).text, el.name.text);
    else if (ts.isExportAssignment(st) && ts.isIdentifier(st.expression))
      push(st.expression.text, "default");
  }
  return out;
}

function isExported(fn) {
  const decl = ts.isFunctionDeclaration(fn) ? fn : fn.parent?.parent?.parent; // arrow -> VariableDeclaration -> List -> Statement
  return !!(
    decl &&
    ts.canHaveModifiers?.(decl) &&
    ts.getModifiers(decl)?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)
  );
}

/**
 * Count one file. Returns `{ reads, helpers, exportedHelpers }`: `reads` is
 * every env read by name (`<dynamic>` for an unresolved index), counted or
 * not; the caller applies the allow classes.
 */
export function countEnvReads(fileName, text, external = new Map()) {
  const sf = ts.createSourceFile(
    fileName,
    text,
    ts.ScriptTarget.Latest,
    true,
    fileName.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS
  );

  // Every variable declaration, by name; `declOf` picks the one in scope.
  const declsByName = new Map();
  const envBindings = new Set(); // `const { env } = process` (file-wide)
  const collect = (n) => {
    if (
      ts.isVariableDeclaration(n) &&
      ts.isObjectBindingPattern(n.name) &&
      n.initializer &&
      isProcess(n.initializer)
    )
      for (const el of n.name.elements)
        if (
          ts.isIdentifier(el.name) &&
          (el.propertyName ?? el.name).getText(sf) === "env"
        )
          envBindings.add(el.name.text);
    if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name)) {
      const list = declsByName.get(n.name.text) ?? [];
      list.push(n);
      declsByName.set(n.name.text, list);
    }
    ts.forEachChild(n, collect);
  };
  collect(sf);
  const scopeOf = (d) => {
    for (let p = d.parent; p; p = p.parent)
      if (
        ts.isBlock(p) ||
        ts.isSourceFile(p) ||
        ts.isForOfStatement(p) ||
        ts.isForInStatement(p) ||
        ts.isForStatement(p) ||
        ts.isCaseClause(p) ||
        ts.isModuleBlock(p) ||
        isFn(p)
      )
        return p;
    return sf;
  };
  /** The declaration of `name` visible at node `at` (innermost scope). */
  const declOf = (name, at) => {
    let best = null;
    let bestSize = Infinity;
    for (const d of declsByName.get(name) ?? []) {
      const sc = scopeOf(d);
      if (at.pos < sc.pos || at.end > sc.end) continue;
      const size = sc.end - sc.pos;
      if (size < bestSize) {
        best = d;
        bestSize = size;
      }
    }
    return best;
  };

  /** The function whose parameter list declares identifier `id`, if any. */
  const paramOf = (id) => {
    for (let p = id.parent; p; p = p.parent)
      if (isFn(p)) {
        const i = p.parameters.findIndex(
          (q) => ts.isIdentifier(q.name) && q.name.text === id.text
        );
        if (i >= 0) return { fn: p, index: i };
      }
    return null;
  };

  /** Resolve an expression to env names: string[] | "param" | null. */
  const resolve = (e, depth = 0) => {
    e = unwrap(e);
    if (!e || depth > 10) return null;
    if (ts.isStringLiteral(e) || ts.isNoSubstitutionTemplateLiteral(e))
      return [e.text];
    if (ts.isConditionalExpression(e)) {
      const a = resolve(e.whenTrue, depth + 1);
      const b = resolve(e.whenFalse, depth + 1);
      return Array.isArray(a) && Array.isArray(b) ? [...a, ...b] : null;
    }
    if (ts.isArrayLiteralExpression(e)) {
      const out = [];
      for (const el of e.elements) {
        const r = resolve(
          ts.isSpreadElement(el) ? el.expression : el,
          depth + 1
        );
        if (!Array.isArray(r)) return null;
        out.push(...r);
      }
      return out;
    }
    if (ts.isObjectLiteralExpression(e)) return null; // indexed: see below
    if (ts.isIdentifier(e)) {
      const param = paramOf(e);
      if (param) {
        const fn = param.fn;
        // `.map((n) => process.env[n])` over a const array
        const call = fn.parent;
        if (
          (ts.isArrowFunction(fn) || ts.isFunctionExpression(fn)) &&
          param.index === 0 &&
          call &&
          ts.isCallExpression(call) &&
          call.arguments[0] === fn &&
          ts.isPropertyAccessExpression(call.expression) &&
          ITER_METHODS.has(call.expression.name.text)
        )
          return resolve(call.expression.expression, depth + 1);
        return "param";
      }
      const d = declOf(e.text, e);
      if (!d) return null;
      // `for (const k of LIST)`
      const loop = d.parent?.parent;
      if (
        loop &&
        (ts.isForOfStatement(loop) || ts.isForInStatement(loop)) &&
        loop.initializer === d.parent
      ) {
        if (ts.isForOfStatement(loop))
          return resolve(loop.expression, depth + 1);
        const obj = objectOf(loop.expression);
        return obj ? obj.keys : null;
      }
      return d.initializer ? resolve(d.initializer, depth + 1) : null;
    }
    if (ts.isPropertyAccessExpression(e)) {
      const obj = objectOf(e.expression);
      const prop = obj?.props.get(e.name.text);
      return prop ? resolve(prop, depth + 1) : null;
    }
    if (ts.isElementAccessExpression(e)) {
      const arg = unwrap(e.argumentExpression);
      const obj = objectOf(e.expression);
      if (obj) {
        if (ts.isStringLiteral(arg) && obj.props.has(arg.text))
          return resolve(obj.props.get(arg.text), depth + 1);
        const out = [];
        for (const v of obj.props.values()) {
          const r = resolve(v, depth + 1);
          if (!Array.isArray(r)) return null;
          out.push(...r);
        }
        return out;
      }
      const arr = resolve(e.expression, depth + 1);
      return Array.isArray(arr) ? arr : null;
    }
    return null;
  };

  /** A const object literal behind an expression: its props by key. */
  const objectOf = (e) => {
    e = unwrap(e);
    if (ts.isIdentifier(e)) {
      const d = declOf(e.text, e);
      e = d?.initializer ? unwrap(d.initializer) : null;
    }
    if (!e || !ts.isObjectLiteralExpression(e)) return null;
    const props = new Map();
    for (const p of e.properties)
      if (ts.isPropertyAssignment(p)) {
        const k = ts.isIdentifier(p.name)
          ? p.name.text
          : ts.isStringLiteral(p.name)
            ? p.name.text
            : null;
        if (k !== null) props.set(k, p.initializer);
      }
    return { props, keys: [...props.keys()] };
  };

  /** Is identifier `id` an env alias at its position? */
  const isAlias = (id) => {
    for (let p = id.parent; p; p = p.parent)
      if (isFn(p)) {
        const q = p.parameters.find(
          (x) => ts.isIdentifier(x.name) && x.name.text === id.text
        );
        if (q) return isAliasParam(q, sf);
      }
    const d = declOf(id.text, id);
    return !!(d?.initializer && isProcessEnv(d.initializer));
  };

  const isEnvObj = (n) => {
    n = unwrap(n);
    return (
      isProcessEnv(n) ||
      (ts.isIdentifier(n) && (envBindings.has(n.text) || isAlias(n)))
    );
  };

  /** A plain write (`=`, `delete`); `||=`, `??=`, `+=` read the value too. */
  const isWriteTarget = (n) => {
    const p = n.parent;
    if (ts.isDeleteExpression(p)) return true;
    return (
      ts.isBinaryExpression(p) &&
      p.left === n &&
      p.operatorToken.kind === ts.SyntaxKind.EqualsToken
    );
  };

  // Helpers imported from another file (`external`: exported name -> index).
  const helpers = new Map(); // local name -> param index of the env name
  for (const st of sf.statements)
    if (
      ts.isImportDeclaration(st) &&
      st.importClause?.namedBindings &&
      ts.isNamedImports(st.importClause.namedBindings)
    )
      for (const el of st.importClause.namedBindings.elements) {
        const imported = (el.propertyName ?? el.name).text;
        if (external.has(imported))
          helpers.set(el.name.text, external.get(imported));
      }

  // Pass 1: env helpers of this file: a function indexing the env with one of
  // its own parameters, or passing one as the name to another helper (to a
  // fixpoint, so `videoMax(name)` -> `envInt(env, name)` is a helper too).
  const helperFns = new Set();
  const exportedHelpers = {};
  const exportList = exportListNames(sf);
  const markHelper = (arg) => {
    const { fn, index } = paramOf(arg);
    const name = fnName(fn);
    if (!name || helperFns.has(fn)) return false;
    helpers.set(name, index);
    helperFns.add(fn);
    if (isExported(fn)) exportedHelpers[name] = index;
    for (const exported of exportList.get(name) ?? [])
      exportedHelpers[exported] = index;
    return true;
  };
  for (let changed = true, round = 0; changed && round < 6; round++) {
    changed = false;
    const findHelpers = (n) => {
      let arg = null;
      if (
        ts.isElementAccessExpression(n) &&
        isEnvObj(n.expression) &&
        !isWriteTarget(n)
      )
        arg = unwrap(n.argumentExpression);
      else if (
        ts.isCallExpression(n) &&
        ts.isIdentifier(n.expression) &&
        helpers.has(n.expression.text)
      )
        arg = unwrap(n.arguments[helpers.get(n.expression.text)]);
      if (arg && ts.isIdentifier(arg) && resolve(arg) === "param")
        changed = markHelper(arg) || changed;
      ts.forEachChild(n, findHelpers);
    };
    findHelpers(sf);
  }

  // Pass 2: count.
  const reads = {};
  const add = (names) => {
    for (const k of names) reads[k] = (reads[k] ?? 0) + 1;
  };
  const visit = (n) => {
    if (ts.isPropertyAccessExpression(n) && isEnvObj(n.expression)) {
      if (!isWriteTarget(n)) add([n.name.text]);
    } else if (ts.isElementAccessExpression(n) && isEnvObj(n.expression)) {
      if (!isWriteTarget(n)) {
        const r = resolve(n.argumentExpression);
        if (r === "param") {
          const owner = paramOf(unwrap(n.argumentExpression)).fn;
          if (!helperFns.has(owner)) add(["<dynamic>"]);
        } else add(Array.isArray(r) ? r : ["<dynamic>"]);
      }
    } else if (
      ts.isVariableDeclaration(n) &&
      ts.isObjectBindingPattern(n.name) &&
      n.initializer &&
      isEnvObj(n.initializer)
    ) {
      for (const el of n.name.elements) {
        const key = el.propertyName ?? el.name;
        if (el.dotDotDotToken)
          add(["<dynamic>"]); // `...rest` takes every other name
        else if (ts.isIdentifier(key) || ts.isStringLiteral(key))
          add([key.text]);
        else add(["<dynamic>"]);
      }
    } else if (
      ts.isBinaryExpression(n) &&
      n.operatorToken.kind === ts.SyntaxKind.InKeyword &&
      isEnvObj(n.right)
    ) {
      const r = resolve(n.left);
      add(Array.isArray(r) ? r : ["<dynamic>"]);
    } else if (
      ts.isCallExpression(n) &&
      ts.isPropertyAccessExpression(n.expression) &&
      ts.isIdentifier(n.expression.expression) &&
      n.expression.expression.text === "Object" &&
      ["keys", "values", "entries"].includes(n.expression.name.text) &&
      n.arguments[0] &&
      isEnvObj(n.arguments[0])
    ) {
      add(["<dynamic>"]); // enumerating the env hides which names it reads
    } else if (
      ts.isCallExpression(n) &&
      ts.isIdentifier(n.expression) &&
      helpers.has(n.expression.text)
    ) {
      const arg = n.arguments[helpers.get(n.expression.text)];
      const r = arg ? resolve(arg) : null;
      if (r === "param" && helperFns.has(paramOf(unwrap(arg)).fn)) {
        // a helper forwarding its own parameter: its callers count
      } else add(Array.isArray(r) ? r : ["<dynamic>"]);
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return { reads, helpers: [...helpers.keys()], exportedHelpers };
}

/** The names of the runtime-floor class, read from each door's AST. */
export function runtimeFloorNames(repo) {
  const out = new Map();
  for (const door of RUNTIME_DOORS) {
    const text = readFileSync(join(repo, door.file), "utf8");
    const sf = ts.createSourceFile(door.file, text, ts.ScriptTarget.Latest);
    let found = false;
    const visit = (n) => {
      if (
        ts.isVariableDeclaration(n) &&
        ts.isIdentifier(n.name) &&
        n.name.text === door.constName &&
        n.initializer
      ) {
        const arr = unwrap(n.initializer);
        if (ts.isArrayLiteralExpression(arr))
          for (const el of arr.elements)
            if (ts.isStringLiteral(el)) {
              out.set(el.text, door.file);
              found = true;
            }
      }
      ts.forEachChild(n, visit);
    };
    visit(sf);
    if (!found)
      throw new Error(
        `${door.file}: ${door.constName} is gone or empty: fix RUNTIME_DOORS`
      );
  }
  return out;
}

/**
 * Which allow class a name read in file `rel` falls in, or null (it counts).
 * A class with `paths` allows its names only in files matching it.
 */
export function classify(name, ctx, rel = "") {
  if (name === "<dynamic>") return null;
  if (ctx.schema.exact.has(name)) return "schema-infra";
  if (ctx.schema.prefixes.some((p) => name.startsWith(p)))
    return "schema-infra";
  if (ctx.floor.has(name)) return "runtime-floor";
  for (const [cls, c] of Object.entries(ALLOW_CLASSES))
    if (c.names.includes(name) && (!c.paths || c.paths.test(rel))) return cls;
  return null;
}

/** Every scanned file under `roots` (absolute), sorted. */
export function listScannedFiles(roots) {
  const out = [];
  const walk = (dir) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, e.name);
      if (e.isDirectory()) {
        if (!SKIP_DIRS.has(e.name)) walk(p);
      } else if (
        e.isFile() &&
        /\.tsx?$/.test(e.name) &&
        !SKIP_FILE_RE.test(e.name)
      ) {
        out.push(p);
      }
    }
  };
  for (const r of roots) if (existsSync(r)) walk(r);
  return out.sort();
}

/**
 * Scan the backend at `repo`. `counted`: file -> { NAME: n } for the reads
 * no allow class covers (files with one only). `allowed`: class -> name -> n.
 * `reads`: every read by name (all classes). `sites`: name -> files.
 * `exportedHelpers`: file -> the env helpers it exports (followed into the
 * files that import them).
 */
export function scanEnvConfig(repo, opts = {}) {
  const roots = opts.roots ?? listRoots(repo);
  const ctx = {
    schema: opts.schema ?? schemaInfra(repo),
    floor: opts.floor ?? runtimeFloorNames(repo),
  };
  const files = listScannedFiles(roots.map((r) => join(repo, r)));
  const rels = files.map((f) =>
    f
      .slice(repo.length + 1)
      .split("\\")
      .join("/")
  );
  const texts = files.map((f) => readFileSync(f, "utf8"));
  // Pre-pass: helpers exported by any scanned file, so a call of one from
  // another file counts the name it passes. Re-run until no new helper
  // appears (a helper that forwards to an imported helper is one too).
  const external = new Map();
  const exportedHelpers = {};
  for (let size = -1, round = 0; size !== external.size && round < 4; round++) {
    size = external.size;
    files.forEach((f, i) => {
      const c = countEnvReads(f, texts[i], external);
      for (const [name, index] of Object.entries(c.exportedHelpers)) {
        external.set(name, index);
        const list = (exportedHelpers[rels[i]] ??= []);
        if (!list.includes(name)) list.push(name);
      }
    });
  }
  const counted = new Map();
  const allowed = {};
  const reads = {};
  const sites = {};
  let total = 0;
  files.forEach((f, i) => {
    const rel = rels[i];
    const c = countEnvReads(f, texts[i], external);
    const mine = {};
    for (const [name, n] of Object.entries(c.reads)) {
      total += n;
      reads[name] = (reads[name] ?? 0) + n;
      (sites[name] ??= []).push(rel);
      const cls = classify(name, ctx, rel);
      if (cls) {
        allowed[cls] ??= {};
        allowed[cls][name] = (allowed[cls][name] ?? 0) + n;
      } else mine[name] = n;
    }
    if (Object.keys(mine).length) counted.set(rel, mine);
  });
  return {
    files: files.length,
    roots,
    total,
    counted,
    allowed,
    reads,
    sites,
    exportedHelpers,
  };
}
