/**
 * `/setup/service` mints a service key (an app's key), so it never mints one
 * that never expires (founder, 19 Dec 2026: "never expires" only for a
 * person's own key). Any active `hub-protocol.write` key can call this door,
 * an AI's included, so before this an AI could mint a permanent key.
 *
 * WHAT THIS TESTS, precisely (as `setup-service.privileged-scopes.test.ts`
 * explains, the handler's auth reaches the database before the branch, so the
 * route is not driven here):
 *  1. the shared rule `keyLifetimeRefusal` for real (the handler calls it);
 *  2. a source tripwire: the handler calls it with "app" on the parsed
 *     lifetime, BEFORE it resolves the expiry. It proves the check is present
 *     and ordered, not that every future mint path in this file has one.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { NEVER_EXPIRES_PERSON_ONLY } from "@synap-core/types/grants";
import { keyLifetimeRefusal } from "../../../services/key-grant.js";
import { stripComments } from "../../../../../../scripts/strip-comments.mjs";

describe("keyLifetimeRefusal", () => {
  it("refuses never for an app's key and an AI's key", () => {
    expect(keyLifetimeRefusal("app", null)).toBe(NEVER_EXPIRES_PERSON_ONLY);
    expect(keyLifetimeRefusal("ai", null)).toBe(NEVER_EXPIRES_PERSON_ONLY);
  });

  it("allows never for a person's own key", () => {
    expect(keyLifetimeRefusal("person", null)).toBeNull();
  });

  it("allows a bounded lifetime, or the default, for every holder", () => {
    for (const holder of ["person", "ai", "app"] as const) {
      expect(keyLifetimeRefusal(holder, undefined)).toBeNull();
      expect(keyLifetimeRefusal(holder, 30)).toBeNull();
    }
  });
});

describe("source tripwire: /setup/service refuses never before it resolves the expiry", () => {
  it('calls keyLifetimeRefusal("app", parsedTtl.data) ahead of resolveKeyExpiry', () => {
    const src = readFileSync(
      new URL("./setup.ts", import.meta.url).pathname,
      "utf-8"
    );
    // Non-vacuity: the file we think we read.
    expect(src).toContain('app.post("/setup/service"');
    // A comment naming the call must not satisfy the scan.
    const code = stripComments(src, "ts");
    const handlerAt = code.indexOf('app.post("/setup/service"');
    const refusalAt = code.indexOf(
      'keyLifetimeRefusal("app", parsedTtl.data)',
      handlerAt
    );
    const resolveAt = code.indexOf(
      "resolveKeyExpiry(parsedTtl.data)",
      handlerAt
    );
    expect(refusalAt).toBeGreaterThan(handlerAt);
    expect(resolveAt).toBeGreaterThan(refusalAt);
  });
});
