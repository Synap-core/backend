import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { PgDialect } from "drizzle-orm/pg-core";
import {
  isRuleExpired,
  normalizeExpiresAt,
  ruleNotExpiredWhere,
  withRuleExpiry,
} from "./expiry.js";
import { visibleSkillsWhere } from "../skills/visibility.js";

/**
 * Local Postgres is not available to this suite, so "an expired rule is
 * excluded from the reader" is proven by RENDERING the real predicate and
 * EVALUATING it — never by restating the rule in JS (that would pass no matter
 * what the predicate says).
 *
 * `evaluate` understands exactly one shape: the two-armed NULL-or-greater
 * comparison over the same JSONB path against one bound `now`. Deliberately
 * narrow — it reads the production SQL rather than duplicating it, so changing
 * the operator (or dropping an arm) moves every verdict below.
 */
function render(sql: Parameters<PgDialect["sqlToQuery"]>[0]): {
  sql: string;
  params: unknown[];
} {
  const q = new PgDialect().sqlToQuery(sql);
  return { sql: q.sql, params: q.params };
}

/** Evaluate the standalone predicate against a row's stored `expiresAt`. */
function evaluate(row: { expiresAt: string | null }): boolean {
  const { sql, params } = render(ruleNotExpiredWhere());
  const m =
    /^\(\s*"skills"\."metadata"\s*#>>\s*\$1\s+IS NULL\s+OR\s+"skills"\."metadata"\s*#>>\s*\$2\s*(>|>=)\s*\$3\s*\)$/.exec(
      sql.trim()
    );
  if (!m) {
    throw new Error(
      `the expiry predicate is no longer a NULL-or-compare over one JSONB ` +
        `path, so this test can no longer judge it honestly — rewrite the ` +
        `evaluator. Got: ${sql}`
    );
  }
  expect(params[0]).toBe("{rule,expiresAt}");
  expect(params[1]).toBe("{rule,expiresAt}");
  const op = m[1];
  const now = String(params[2]);
  // `#>>` on an absent path yields SQL NULL — that is the "no expiry" arm.
  if (row.expiresAt === null) return true;
  return op === ">" ? row.expiresAt > now : row.expiresAt >= now;
}

describe("ruleNotExpiredWhere — which rules still apply", () => {
  it("EXCLUDES a rule whose expiry has passed", () => {
    expect(evaluate({ expiresAt: "2020-01-01T00:00:00.000Z" })).toBe(false);
  });

  it("keeps a rule whose expiry is still in the future", () => {
    expect(evaluate({ expiresAt: "2099-01-01T00:00:00.000Z" })).toBe(true);
  });

  /**
   * THE assertion that protects "absent means no expiry, never expired".
   * Every rule written before this field existed carries no key at all; if the
   * NULL arm were dropped, the whole existing corpus would vanish from the
   * model's prompt at once. No migration, no backfill — this arm is why.
   */
  it("keeps a rule with NO expiry — absent is never 'expired'", () => {
    expect(evaluate({ expiresAt: null })).toBe(true);
  });

  /**
   * The predicate must not cast in SQL. `metadata` is JSONB so the value is
   * text, and Postgres does not guarantee short-circuit evaluation of an OR —
   * one hand-edited row would make the whole LIST query throw.
   */
  it("compares as text, never `::timestamptz` (a bad row must not error the list)", () => {
    expect(render(ruleNotExpiredWhere()).sql).not.toContain("timestamptz");
  });

  it("binds `now` as the canonical ISO form the stored value is normalised to", () => {
    const now = new Date("2026-09-02T10:00:00.000Z");
    expect(render(ruleNotExpiredWhere(now)).params[2]).toBe(
      "2026-09-02T10:00:00.000Z"
    );
  });
});

/**
 * The predicate only hides anything if the read doors actually AND it in.
 * `visibleSkillsWhere` is the narrowest point EVERY rule reader inherits:
 *   - the IS prompt path: `/api/hub/agent-skills/executable`
 *     → hub `skills.getSkills` → tRPC `skills.list`.
 * So this is enforcement at one door, not three copies of a filter.
 *
 * ⚠️ The two entries that used to be listed here — `GET /api/hub/rules` and
 * `skills.listRules` — were WRONG to be, and this file asserted their wrongness
 * as if it were the design. They are OWNER-FACING; expiry must stop a rule
 * ACTING without hiding it, and inheriting the filter made an expired rule a
 * ghost nobody could renew. They now pass `{ includeExpired: true }`.
 *
 * Note what that means about tests: `expiry-enforced.tripwire.test.ts` asserted
 * the OPPOSITE of this file about the very same door, and BOTH were green —
 * one grepped a token the file never types, the other rendered the SQL. Two
 * contradictory intents can coexist for as long as they measure different
 * things.
 */
describe("the shared read door applies it", () => {
  const here = dirname(fileURLToPath(import.meta.url));
  const read = (p: string): string => readFileSync(join(here, p), "utf8");

  it("visibleSkillsWhere ANDs the expiry predicate into its returned SQL", () => {
    for (const workspaceId of [
      undefined,
      "11111111-1111-1111-1111-111111111111",
    ]) {
      const { sql } = render(visibleSkillsWhere("user-1", workspaceId));
      expect(sql).toContain(`"skills"."metadata" #>>`);
      // ANDed, not ORed — an expired rule must not be re-admitted by a tier.
      expect(sql).toMatch(/\band\b/i);
    }
  });

  it("the waiver actually removes it — otherwise the flag is decoration", () => {
    const { sql } = render(
      visibleSkillsWhere("user-1", undefined, { includeExpired: true })
    );
    expect(sql).not.toContain(`"skills"."metadata" #>>`);
  });

  it("the waiver is OPT-IN: absent and `false` both still enforce", () => {
    // Fail-safe. A door that forgets the option, or passes an empty object,
    // must over-filter (an expired rule is missing) rather than leak a lapsed
    // standing permission into an agent's prompt.
    for (const options of [undefined, {}, { includeExpired: false }]) {
      const { sql } = render(visibleSkillsWhere("user-1", undefined, options));
      expect(sql).toContain(`"skills"."metadata" #>>`);
    }
  });

  it("the IS prompt path inherits it: skills.list waives only when asked", () => {
    // The console's rules inventory opts in (`includeExpired: true`) so an
    // owner can renew an ended rule; the IS never passes it, so its prompt
    // read keeps the expiry floor (the opt-in test above proves absent and
    // false both enforce).
    const src = read("../../routers/skills.ts");
    expect(src).toContain(
      "const includeExpired = input?.includeExpired === true;"
    );
    expect(src).toContain(
      "visibleSkillsWhere(userId, input?.workspaceId, { includeExpired })"
    );
  });
});

describe("normalizeExpiresAt / isRuleExpired — the JS mirror", () => {
  it("canonicalises any parseable instant to the SQL-comparable form", () => {
    expect(normalizeExpiresAt("2027-03-01T12:00:00+02:00")).toBe(
      "2027-03-01T10:00:00.000Z"
    );
    expect(normalizeExpiresAt(new Date(0))).toBe("1970-01-01T00:00:00.000Z");
  });

  it("returns undefined for absent, throws for a non-instant", () => {
    expect(normalizeExpiresAt(undefined)).toBeUndefined();
    expect(normalizeExpiresAt(null)).toBeUndefined();
    expect(() => normalizeExpiresAt("soon")).toThrow(/not a valid instant/);
  });

  it("agrees with the SQL verdict on both arms", () => {
    const now = new Date("2026-09-02T10:00:00.000Z");
    expect(isRuleExpired(undefined, now)).toBe(false);
    expect(isRuleExpired("2020-01-01T00:00:00.000Z", now)).toBe(true);
    expect(isRuleExpired("2099-01-01T00:00:00.000Z", now)).toBe(false);
  });
});

/**
 * RENEWING A RULE MUST NOT CORRUPT IT.
 *
 * Before `renewRule` existed, the only way to move a review date was
 * `skills.update`'s SHALLOW-merged `metadata` patch — which replaces the whole
 * `rule` object, so every field the caller failed to resend was destroyed.
 * These pin the negative guarantee: exactly one key changes.
 */
describe("withRuleExpiry", () => {
  const FULL = {
    v: 1 as const,
    intent: "When a client emails an invoice, file it under that client",
    scope: { kind: "workspace" as const, workspaceId: "ws-1" },
    expiresAt: "2027-01-01T00:00:00.000Z",
    factSkillId: "fact-1",
    behaviours: [{ automationId: "auto-1", flowHash: "h1" }],
    routing: { classified: true },
  };

  it("changes the review date and NOTHING else", () => {
    const next = withRuleExpiry(FULL, "2028-06-01T00:00:00.000Z");
    expect(next.expiresAt).toBe("2028-06-01T00:00:00.000Z");
    // The whole point: every other key survives, by value.
    expect({ ...next, expiresAt: FULL.expiresAt }).toEqual(FULL);
  });

  it("preserves intent and behaviours — the two that shallow-merge destroyed", () => {
    const next = withRuleExpiry(FULL, "2028-06-01T00:00:00.000Z");
    // `intent` IS the prose an agent reads; `behaviours` holds the divergence
    // snapshot that nothing else can hold.
    expect(next.intent).toBe(FULL.intent);
    expect(next.behaviours).toEqual(FULL.behaviours);
  });

  it("null CLEARS the date by DELETING the key, not by storing undefined", () => {
    const next = withRuleExpiry(FULL, null);
    expect("expiresAt" in next).toBe(false);
    expect({ ...next, expiresAt: FULL.expiresAt }).toEqual(FULL);
  });

  it("normalises through the same door the create path uses", () => {
    // A second date format here would produce a rule that reads unexpired to
    // SQL and expired to JS.
    const next = withRuleExpiry(FULL, "2027-03-01T12:00:00+02:00");
    expect(next.expiresAt).toBe(
      normalizeExpiresAt("2027-03-01T12:00:00+02:00")
    );
    expect(next.expiresAt).toBe("2027-03-01T10:00:00.000Z");
  });

  it("does not mutate the input", () => {
    const before = JSON.parse(JSON.stringify(FULL));
    withRuleExpiry(FULL, null);
    expect(FULL).toEqual(before);
  });

  it("rejects an unparseable date rather than storing it or silently clearing", () => {
    // Silently clearing would turn a typo into "this rule never expires".
    expect(() => withRuleExpiry(FULL, "next tuesday")).toThrow();
  });

  it("adds a date to a rule that had none", () => {
    const { expiresAt: _drop, ...noExpiry } = FULL;
    const next = withRuleExpiry(noExpiry, "2028-06-01T00:00:00.000Z");
    expect(next.expiresAt).toBe("2028-06-01T00:00:00.000Z");
  });
});
