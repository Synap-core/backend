/**
 * A Date inside a raw `sql` template reaches Postgres as ISO text on the
 * REAL client (`client-pg.ts`), not only through a helper. No database is
 * opened: postgres.js connects on the first query, and none is made.
 *
 * The premise is checked too: drizzle alone leaves the timestamp serializer
 * the identity (a Date passes through untouched, which postgres.js's string
 * writer then refuses). If a drizzle upgrade starts serializing Dates, that
 * assertion goes red and this fix can be retired.
 */
import { describe, expect, it } from "vitest";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { sql } from "./client-pg.js";
import {
  DATE_PARAM_TYPE_OIDS,
  serializeDateParam,
} from "./date-serializers.js";

const d = new Date("2026-12-20T14:22:00.413Z");
type Serializers = Record<string, (v: unknown) => unknown>;
const serializersOf = (c: unknown) =>
  (c as { options: { serializers: Serializers } }).options.serializers;

describe("a Date param on the pod's client", () => {
  it("premise: drizzle alone passes a Date through untouched", () => {
    const fresh = postgres("postgres://nobody@127.0.0.1:1/none", { max: 1 });
    drizzle(fresh);
    for (const oid of DATE_PARAM_TYPE_OIDS)
      expect(serializersOf(fresh)[oid]!(d), oid).toBe(d);
  });

  it("the real client sends it as ISO text, and leaves strings as drizzle sends them", () => {
    const s = serializersOf(sql);
    for (const oid of DATE_PARAM_TYPE_OIDS) {
      expect(s[oid]!(d), oid).toBe("2026-12-20T14:22:00.413Z");
      expect(s[oid]!("2026-12-20 14:22:00+00"), oid).toBe(
        "2026-12-20 14:22:00+00"
      );
    }
  });

  it("anything that is not a Date passes unchanged", () => {
    for (const v of [null, undefined, 0, "x", { a: 1 }])
      expect(serializeDateParam(v)).toBe(v);
  });
});
