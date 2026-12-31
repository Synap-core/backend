/**
 * READ SNAPSHOT — a read-through cache over a Drizzle handle, for ONE read
 * that asks the governance resolver the same questions many times (the
 * agent × work matrix, `governance.matrix`).
 *
 * Why not a second resolver: the matrix must show what the REAL write would
 * do. Feeding the unchanged resolver (`dryRunAgentGovernanceDecision`) a
 * handle that memoizes identical SELECTs keeps ONE ladder — the rung order,
 * the scoring, the host step all stay where they are — and turns "agents ×
 * columns × probes" calls into roughly one query per distinct (agent, space)
 * instead of one per cell.
 *
 * Contract:
 *   - SELECTs only. A write (insert / update / delete / transaction / execute)
 *     THROWS: a snapshot that could write would not be a read.
 *   - Identical query INPUTS ⇒ one round trip. A read is keyed by the calls
 *     that built it (`select(fields).from(table).where(cond)…`) and their
 *     arguments, walked as data — never by building its SQL: the matrix makes
 *     ~37k keyed reads per request, and `toSQL()` on each was most of its
 *     time (profile, 28 Dec 2026). A column or table (any Drizzle object
 *     that is not a SQL fragment) is keyed by identity, so an unknown object
 *     can only miss, never answer for another read.
 *   - One instant per request: a timestamp parameter is keyed by its offset,
 *     to the minute, from the moment it is read. Every `expires_at > now()`
 *     and every "since 24 hours ago" asked during the request gets the
 *     snapshot's first answer, however long the request runs (keyed against
 *     the snapshot's birth instead, a read past the half minute re-read
 *     every rule query).
 *   - Lives for one request: never store it, never share it across users.
 */

import { entityKind } from "drizzle-orm";

const CLOCK_STEP_MS = 60_000;
const ISO_INSTANT =
  /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}(:?\d{2})?)?$/;
const WRITE_METHODS = new Set([
  "insert",
  "update",
  "delete",
  "transaction",
  "execute",
]);

interface SqlLike {
  toSQL: () => { sql: string; params: unknown[] };
  then: PromiseLike<unknown>["then"];
}

function isQuery(x: unknown): x is SqlLike {
  return (
    !!x &&
    typeof x === "object" &&
    typeof (x as SqlLike).toSQL === "function" &&
    typeof (x as SqlLike).then === "function"
  );
}

/** One step of the chain that reached an object: a property read or a call. */
interface Step {
  parent: Step | null;
  prop: string;
  args?: unknown[];
}

export interface ReadSnapshotStats {
  /** Round trips actually made. */
  readonly queries: number;
  /** Answers served from the snapshot. */
  readonly hits: number;
}

export function createReadSnapshot<T extends object>(
  db: T
): { db: T; stats: () => ReadSnapshotStats } {
  const cache = new Map<string, Promise<unknown>>();
  let queries = 0;
  let hits = 0;

  // How each real object was reached from `db`. A Drizzle builder mutates
  // itself and returns `this`, so the LATEST step recorded on an object is
  // its state when it is awaited.
  const reachedBy = new WeakMap<object, Step>();
  const identities = new WeakMap<object, number>();
  let nextIdentity = 0;
  const proxies = new WeakSet<object>();

  const identity = (o: object): string => {
    let n = identities.get(o);
    if (n === undefined) identities.set(o, (n = nextIdentity++));
    return `#${n}`;
  };
  const instant = (at: number, now: number) =>
    `<now${Math.round((at - now) / CLOCK_STEP_MS)}m>`;

  // A value as the query will read it, without building any SQL.
  const ser = (v: unknown, now: number): string => {
    if (v === null) return "null";
    switch (typeof v) {
      case "undefined":
        return "u";
      case "string":
        // A timestamp may already be mapped to an ISO string by its column.
        return ISO_INSTANT.test(v)
          ? `t${instant(Date.parse(v), now)}`
          : JSON.stringify(v);
      case "number":
        return `n${v}`;
      case "boolean":
        return v ? "T" : "F";
      case "bigint":
        return `${v}n`;
      case "symbol":
        return String(v);
      case "function":
        return identity(v);
    }
    const o = v as Record<string | symbol, unknown>;
    if (v instanceof Date) return `d${instant(v.getTime(), now)}`;
    if (Array.isArray(v)) return `[${v.map((x) => ser(x, now)).join(",")}]`;
    if (proxies.has(o)) return identity(o);
    const ctor: unknown = o.constructor;
    const kind =
      typeof ctor === "function"
        ? (ctor as unknown as Record<symbol, unknown>)[entityKind]
        : undefined;
    switch (kind) {
      case "SQL":
        return `Q${o.shouldInlineParams ? "!" : ""}${ser(o.decoder, now)}${ser(o.queryChunks, now)}`;
      case "StringChunk":
        return `S${JSON.stringify(o.value)}`;
      case "Param":
        return `P(${ser(o.value, now)},${ser(o.encoder, now)})`;
      case "Name":
        return `N${JSON.stringify(o.value)}`;
      case "Placeholder":
        return `H${JSON.stringify(o.name)}`;
      case "SQL.Aliased":
        return `A(${ser(o.sql, now)},${JSON.stringify(o.fieldAlias)})`;
      case undefined: {
        const proto = Object.getPrototypeOf(o);
        if (proto !== Object.prototype && proto !== null) return identity(o);
        let out = "{";
        for (const k of Object.keys(o))
          out += `${JSON.stringify(k)}:${ser(o[k], now)},`;
        return `${out}}`;
      }
      default:
        // A column, a table, a view, a subquery…
        return identity(o);
    }
  };

  const keyOf = (q: SqlLike): string => {
    const now = Date.now();
    const step = reachedBy.get(q);
    if (!step) {
      // Not reached through this snapshot's calls: key by its SQL.
      const { sql, params } = q.toSQL();
      return `sql:${JSON.stringify(sql)}${ser(params, now)}`;
    }
    let key = "";
    for (let s: Step | null = step; s; s = s.parent)
      key = `.${s.prop}${s.args ? `(${ser(s.args, now)})` : ""}${key}`;
    return key;
  };

  const wrap = (target: unknown, path: string): unknown => {
    if (
      !target ||
      (typeof target !== "object" && typeof target !== "function")
    ) {
      return target;
    }
    const proxy = new Proxy(target as object, {
      get(obj, prop) {
        if (prop === "then" && isQuery(obj)) {
          const key = keyOf(obj);
          let pending = cache.get(key);
          if (pending) hits += 1;
          else {
            queries += 1;
            pending = Promise.resolve(obj);
            cache.set(key, pending);
          }
          return (
            onFulfilled?: (v: unknown) => unknown,
            onRejected?: (e: unknown) => unknown
          ) => pending!.then(onFulfilled, onRejected);
        }
        if (
          typeof prop === "string" &&
          path === "" &&
          WRITE_METHODS.has(prop)
        ) {
          throw new Error(
            `read snapshot: "${prop}" is a write — a snapshot only reads`
          );
        }
        // Read against the real object (never the proxy): getters that touch
        // private class fields need their own `this`.
        const value = Reflect.get(obj, prop);
        const name = String(prop);
        if (typeof value === "function") {
          return (...args: unknown[]) => {
            const out = value.apply(obj, args);
            if (out && typeof out === "object")
              reachedBy.set(out, {
                parent: reachedBy.get(obj) ?? null,
                prop: name,
                args,
              });
            return wrap(out, `${path}.${name}`);
          };
        }
        if (typeof value === "object" && value !== null) {
          reachedBy.set(value, {
            parent: reachedBy.get(obj) ?? null,
            prop: name,
          });
          return wrap(value, `${path}.${name}`);
        }
        return value;
      },
    });
    proxies.add(proxy);
    return proxy;
  };

  return {
    db: wrap(db, "") as T,
    stats: () => ({ queries, hits }),
  };
}
