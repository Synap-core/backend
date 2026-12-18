/**
 * A Hub REST 403 carrying a denial of the key's grant says so in fields:
 * `code` / `reasonCode` "GRANT_DENIED" and the refused `action`. Driven
 * through a Hono app with the REAL middleware and the REAL `grantWriteDenial`
 * (a workspace write: no database read), as the doors answer today.
 *
 * Rows, each ruling out a wrong implementation:
 *  - `{ error: reason }` gains the three fields, its words unchanged;
 *  - words that WRAP the sentence ("Permission denied: …") are tagged too;
 *  - a 403 for another reason in a request that also produced a denial is
 *    left alone (the fields follow the sentence, not the request);
 *  - the same sentence typed by hand, with no denial produced, is left alone
 *    (no prefix matching: only a denial the producer recorded is tagged);
 *  - a field the route set is never overwritten;
 *  - the hub mounts it OUTSIDE auth, so every route is wrapped;
 *  - every source file that WORDS a grant denial records it
 *    (`recordGrantDenial` / `grantWriteDenial`), derived from the tree;
 *  - the body names the refused `permission`, and carries the `request` the
 *    denial filed, only when it filed one (Approvals v2 wave 1).
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import { Hono } from "hono";
import { grantOfScope, runWithGrant } from "@synap/database";
import {
  grantWriteDenial,
  recordGrantDenial,
} from "../../../utils/grant-write-check.js";
import {
  filedRequestSentence,
  refusalRequestOf,
} from "../../../services/access-requests/refusal-envelope.js";
import { grantDenialCodeMiddleware } from "./grant-denial-code.js";

const KEY = grantOfScope({ permissions: ["entity"] });
const deny = () =>
  runWithGrant(KEY, () =>
    grantWriteDenial({ subjectType: "workspace", action: "update" })
  );
const SENTENCE = `This key's grant does not allow "workspace.update".`;

function app() {
  const a = new Hono();
  a.use("/*", grantDenialCodeMiddleware);
  a.post("/plain", async (c) => c.json({ error: await deny() }, 403));
  a.post("/wrapped", async (c) =>
    c.json({ error: `Permission denied: ${await deny()}` }, 403)
  );
  a.post("/other", async (c) => {
    await deny(); // a preview that was denied; the refusal is another one
    return c.json({ error: "You are not a member of this workspace" }, 403);
  });
  a.post("/typed", (c) => c.json({ error: SENTENCE }, 403));
  a.post("/own-code", async (c) =>
    c.json({ error: await deny(), code: "ROUTE_CODE" }, 403)
  );
  return a;
}

const post = async (path: string) => {
  const res = await app().request(path, { method: "POST" });
  return {
    status: res.status,
    body: (await res.json()) as Record<string, unknown>,
  };
};

describe("a grant denial on Hub REST carries its code", () => {
  it("the producer's sentence is what the denial says", async () => {
    expect(await deny()).toBe(SENTENCE);
  });

  it("{ error: reason } gains code, reasonCode and the refused action", async () => {
    const r = await post("/plain");
    expect(r.status).toBe(403);
    expect(r.body).toEqual({
      error: SENTENCE,
      code: "GRANT_DENIED",
      reasonCode: "GRANT_DENIED",
      action: "workspace.update",
      // Approvals v2 wave 1: what to ask for (no key here, so nothing filed:
      // no `request`).
      permission: "workspace.update",
    });
  });

  it("a denial that filed the key's request carries it: id, link, status (the agent relays it)", async () => {
    const request = refusalRequestOf("req-77");
    const a = new Hono();
    a.use("/*", grantDenialCodeMiddleware);
    a.post("/filed", (c) => {
      const message = `${SENTENCE} ${filedRequestSentence(request)}`;
      recordGrantDenial(message, "workspace.update", { request });
      return c.json({ error: message }, 403);
    });
    a.post("/not-filed", (c) => {
      recordGrantDenial(SENTENCE, "workspace.update");
      return c.json({ error: SENTENCE }, 403);
    });
    const filed = await a.request("/filed", { method: "POST" });
    expect(filed.status).toBe(403);
    expect(await filed.json()).toMatchObject({
      code: "GRANT_DENIED",
      permission: "workspace.update",
      request: { kind: "access_request", id: "req-77", status: "open" },
    });
    // No request filed: none is invented.
    const plain = (await (
      await a.request("/not-filed", { method: "POST" })
    ).json()) as Record<string, unknown>;
    expect(plain.permission).toBe("workspace.update");
    expect(plain).not.toHaveProperty("request");
  });

  it("words that wrap the sentence are tagged too", async () => {
    const r = await post("/wrapped");
    expect(r.body).toMatchObject({
      code: "GRANT_DENIED",
      action: "workspace.update",
    });
  });

  it("a 403 for another reason is left alone", async () => {
    const r = await post("/other");
    expect(r.body).toEqual({ error: "You are not a member of this workspace" });
  });

  it("the sentence typed by hand, with no denial produced, is left alone", async () => {
    const r = await post("/typed");
    expect(r.body).toEqual({ error: SENTENCE });
  });

  it("a field the route set is kept", async () => {
    const r = await post("/own-code");
    expect(r.body).toMatchObject({
      code: "ROUTE_CODE",
      reasonCode: "GRANT_DENIED",
      action: "workspace.update",
    });
  });

  it("the hub mounts it outside auth, so every route is wrapped", () => {
    const src = readFileSync(
      join(__dirname, "../../hub-protocol-rest.ts"),
      "utf8"
    );
    const code = src.indexOf('app.use("/*", grantDenialCodeMiddleware)');
    const auth = src.indexOf('app.use("/*", hubAuthMiddleware)');
    expect(code).toBeGreaterThan(-1);
    expect(auth).toBeGreaterThan(code);
  });

  // A door that words its own grant denial must record it, or its 403
  // carries no code. Derived from the source tree, never a hand list.
  it("every file that words a grant denial records it", () => {
    const root = join(__dirname, "../../..");
    // Its own structured code already (`code: "GRANT_PROPOSAL_DENIED"`).
    const OWN_CODE = new Set(["access/fenced-proposal.ts"]);
    const wording = /["'`]This key's grant does not allow/;
    const words: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const p = join(dir, name);
        if (statSync(p).isDirectory()) {
          if (name !== "node_modules") walk(p);
        } else if (/\.ts$/.test(name) && !/\.test\.ts$/.test(name)) {
          if (wording.test(readFileSync(p, "utf8"))) words.push(p);
        }
      }
    };
    walk(root);
    expect(words.length).toBeGreaterThanOrEqual(4);
    const silent = words
      .map((p) => relative(root, p))
      .filter((r) => !OWN_CODE.has(r))
      .filter(
        (r) => !/recordGrantDenial\(/.test(readFileSync(join(root, r), "utf8"))
      );
    expect(silent).toEqual([]);
  });
});
