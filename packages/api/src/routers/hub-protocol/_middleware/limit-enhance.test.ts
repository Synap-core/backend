/**
 * A Hub REST 4xx that answers a LIMIT gains `enhance` in ONE place (this
 * middleware), whatever door words it. Driven through a Hono app with the
 * REAL middleware and the REAL producers (`UnknownProfileSlugError`, the
 * database's `ProfileNotFoundError` through the api's own mapper).
 *
 * Rows, each ruling out a wrong implementation:
 *  - `{ error: err.message }` for an unknown profile gains the block;
 *  - the database's profile refusal, mapped, gains it too;
 *  - a 404 for another reason, in a request that also met a limit, is left
 *    alone (the block follows the sentence, not the request);
 *  - the same sentence typed by hand, with no limit produced, is left alone;
 *  - a body that already carries `enhance` is never overwritten;
 *  - the hub mounts it outside auth, so every route is wrapped.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { Hono } from "hono";
import { ProfileNotFoundError } from "@synap/database";
import { UnknownProfileSlugError } from "../../../utils/assert-known-profile-slug.js";
import { mapDbErrorToTRPC } from "../../../utils/error-mappers.js";
import { limitEnhanceMiddleware } from "./limit-enhance.js";

function app() {
  const a = new Hono();
  a.use("/*", limitEnhanceMiddleware);
  a.get("/unknown-profile", (c) => {
    try {
      throw new UnknownProfileSlugError("podcast");
    } catch (err) {
      return c.json({ error: (err as Error).message }, 404);
    }
  });
  a.get("/db-profile", (c) => {
    const mapped = mapDbErrorToTRPC(
      new ProfileNotFoundError("recipe", "user-1", "ws-1")
    );
    return c.json({ error: mapped.message }, 404);
  });
  a.get("/other", (c) => {
    void new UnknownProfileSlugError("podcast"); // met, but not the answer
    return c.json({ error: "Entity e1 not found" }, 404);
  });
  a.get("/typed", (c) =>
    c.json(
      {
        error: new UnknownProfileSlugError("x").message.replace("x", "podcast"),
      },
      404
    )
  );
  a.get("/own", (c) => {
    const err = new UnknownProfileSlugError("podcast");
    return c.json({ error: err.message, enhance: { mine: true } }, 404);
  });
  return a;
}

const get = async (path: string) => {
  const res = await app().request(path);
  return {
    status: res.status,
    body: (await res.json()) as Record<string, unknown>,
  };
};

describe("a Hub REST limit carries enhance", () => {
  it("an unknown profile: the body gains the domain block", async () => {
    const r = await get("/unknown-profile");
    expect(r.status).toBe(404);
    expect(r.body.enhance).toMatchObject({
      limit: "domain",
      search: { verbId: "market.search", query: "podcast", kind: "template" },
      install: { verbId: "market.install", proposes: true },
    });
  });

  it("the database's profile refusal, mapped by the api: the body gains it too", async () => {
    const r = await get("/db-profile");
    expect(r.body.enhance).toMatchObject({
      limit: "domain",
      search: { query: "recipe", kind: "template" },
    });
  });

  it("a 404 for another reason is left alone", async () => {
    const r = await get("/other");
    expect(r.body).toEqual({ error: "Entity e1 not found" });
  });

  it("a sentence that was not produced for this answer is left alone", async () => {
    const r = await get("/typed");
    expect(r.body).not.toHaveProperty("enhance.limit");
  });

  it("a body that already carries enhance keeps its own", async () => {
    const r = await get("/own");
    expect(r.body.enhance).toEqual({ mine: true });
  });

  it("the hub mounts it outside auth, so every route is wrapped", () => {
    const src = readFileSync(
      join(__dirname, "../../hub-protocol-rest.ts"),
      "utf8"
    );
    const mine = src.indexOf('app.use("/*", limitEnhanceMiddleware)');
    const auth = src.indexOf('app.use("/*", hubAuthMiddleware)');
    expect(mine).toBeGreaterThan(-1);
    expect(auth).toBeGreaterThan(mine);
  });
});
