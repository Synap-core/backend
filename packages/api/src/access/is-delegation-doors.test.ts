/**
 * The reads a BOUNDED IS delegation gets beyond its grant
 * (`isDelegationDoorAllowed`) are the delegation's alone: a scoped API key or
 * an app's token holding the same grant is still refused them.
 *
 * Two sides: the fence functions on the founder's turn grant (Synap AI
 * ceiling `entity.*.read` met with the Synap Chat grant), and the source of
 * the hub auth middleware, where the delegation door must be the ONLY caller
 * (a call on the API-key path would hand every scoped key the AI service's
 * runtime reads).
 *
 * Cannot see: the routes themselves (the turn probe
 * `synap-ai-turn-reads.pglite.test.ts` drives the real middleware).
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import type { KeyGrant } from "@synap/database";
import {
  isDelegationDoorAllowed,
  isDelegationDoorRefusal,
  restDoorAllowed,
  restDoorRefusal,
} from "./grant-door-fence.js";

const scope = (
  permissions: string[],
  workspaceIds: string[] | null = null
) => ({ permissions, workspaceIds, projectIds: null, entityIds: null });
/** What a turn holds when the person's Synap AI reads every kind. */
const EVERY_KIND: KeyGrant = {
  scopes: [scope(["entity.*.read"])],
  clientId: null,
};
/** The same, limited to one space. */
const ONE_SPACE: KeyGrant = {
  scopes: [scope(["entity.*.read"], ["11111111-1111-1111-1111-111111111111"])],
  clientId: null,
};
const TURN = "22222222-2222-2222-2222-222222222222";
const OTHER = "33333333-3333-3333-3333-333333333333";

describe("the AI service's runtime reads: the delegation's, never a scoped key's", () => {
  it.each(["/ai-providers/credentials", "/briefs", `/threads/${TURN}/context`])(
    "GET %s: a scoped key with the same grant is refused",
    (path) => {
      expect(restDoorAllowed("GET", path, EVERY_KIND)).toBe(false);
    }
  );

  // `/discover` left this list on purpose (founder decision D3, pod session
  // 171ed5f8): the schema door is admitted to a key that reads some kind, and
  // the ROUTE narrows its answer to the grant (`discoverGrantReach`, tested in
  // `discover-schema.pglite.test.ts`). A key that reads no kind is still refused.
  it("GET /discover: admitted to a key that reads a kind; refused to one that reads none", () => {
    expect(restDoorAllowed("GET", "/discover", EVERY_KIND)).toBe(true);
    expect(
      restDoorAllowed("GET", "/discover", {
        scopes: [scope(["document.read"])],
        clientId: null,
      })
    ).toBe(false);
  });

  it.each([
    "/ai-providers/credentials",
    "/briefs",
    "/discover",
    `/threads/${TURN}/context`,
  ])("GET %s: the bounded delegation reads it", (path) => {
    expect(isDelegationDoorAllowed("GET", path, TURN, EVERY_KIND)).toBe(true);
  });

  it("another thread, another verb or another door is not the turn's", () => {
    expect(
      isDelegationDoorAllowed(
        "GET",
        `/threads/${OTHER}/context`,
        TURN,
        EVERY_KIND
      )
    ).toBe(false);
    expect(
      isDelegationDoorAllowed(
        "GET",
        `/threads/${TURN}/context`,
        null,
        EVERY_KIND
      )
    ).toBe(false);
    expect(
      isDelegationDoorAllowed(
        "POST",
        "/ai-providers/credentials",
        TURN,
        EVERY_KIND
      )
    ).toBe(false);
    for (const path of ["/tools", "/installed", "/orient", "/memory"])
      expect(isDelegationDoorAllowed("GET", path, TURN, EVERY_KIND)).toBe(
        false
      );
  });

  it.each(["/sessions/active", "/compacted-states/latest"])(
    "GET %s: the turn's own conversation memory, for its channel only",
    (path) => {
      expect(restDoorAllowed("GET", path, EVERY_KIND)).toBe(false);
      expect(
        isDelegationDoorAllowed("GET", path, TURN, EVERY_KIND, null, TURN)
      ).toBe(true);
      expect(
        isDelegationDoorAllowed(
          "GET",
          path,
          TURN,
          EVERY_KIND,
          null,
          TURN.toUpperCase()
        )
      ).toBe(true);
      for (const asked of [OTHER, null, undefined])
        expect(
          isDelegationDoorAllowed("GET", path, TURN, EVERY_KIND, null, asked)
        ).toBe(false);
      expect(
        isDelegationDoorAllowed("GET", path, null, EVERY_KIND, null, TURN)
      ).toBe(false);
      expect(
        isDelegationDoorAllowed("POST", path, TURN, EVERY_KIND, null, TURN)
      ).toBe(false);
    }
  );

  it("the kinds catalog needs every kind unbounded (its counts span the floor)", () => {
    expect(isDelegationDoorAllowed("GET", "/discover", TURN, ONE_SPACE)).toBe(
      false
    );
  });

  it("tool briefs carry a space's governance: only for a space the grant reaches", () => {
    const A = "11111111-1111-1111-1111-111111111111";
    const B = "44444444-4444-4444-4444-444444444444";
    expect(isDelegationDoorAllowed("GET", "/briefs", TURN, ONE_SPACE, A)).toBe(
      true
    );
    expect(isDelegationDoorAllowed("GET", "/briefs", TURN, ONE_SPACE, B)).toBe(
      false
    );
    expect(
      isDelegationDoorRefusal("GET", "/briefs", ONE_SPACE, B).error
    ).toContain(B);
    expect(isDelegationDoorAllowed("GET", "/briefs", TURN, EVERY_KIND, B)).toBe(
      true
    );
  });

  it("a refused classified door names what would open it", () => {
    const r = restDoorRefusal("GET", "/orient", EVERY_KIND);
    expect(r.missing).toEqual(
      expect.arrayContaining(["project.read", "session.read"])
    );
    expect(r.error).toContain("refusal, not an empty answer");
  });
});

describe("source: only the delegation door asks isDelegationDoorAllowed", () => {
  const src = readFileSync(
    fileURLToPath(
      new URL("../routers/hub-protocol/_middleware/auth.ts", import.meta.url)
    ),
    "utf8"
  );

  it("is called exactly once, inside authenticateIsDelegation", () => {
    const calls = [...src.matchAll(/isDelegationDoorAllowed\(/g)].map(
      (m) => m.index!
    );
    expect(calls).toHaveLength(1);
    const start = src.indexOf("async function authenticateIsDelegation(");
    expect(start).toBeGreaterThan(-1);
    const end = src.indexOf("\n}\n", start);
    expect(calls[0]!).toBeGreaterThan(start);
    expect(calls[0]!).toBeLessThan(end);
  });

  it("the turn's own channel is entered only inside authenticateIsDelegation", () => {
    const calls = [...src.matchAll(/runWithTurnChannel\(/g)].map(
      (m) => m.index!
    );
    expect(calls).toHaveLength(1);
    const start = src.indexOf("async function authenticateIsDelegation(");
    const end = src.indexOf("\n}\n", start);
    expect(calls[0]!).toBeGreaterThan(start);
    expect(calls[0]!).toBeLessThan(end);
  });
});
