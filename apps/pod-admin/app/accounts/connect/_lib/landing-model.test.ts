/**
 * The old Accounts landing's link (`landing-model.ts`): every param is checked
 * (a foreign `return` is never followed), and the address it hands over to is
 * the ONE connect step, "Add a source" (`/sources/add?step=service&service=`).
 */
import { describe, expect, it } from "vitest";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  isServedPath,
  readLandingParams,
  safeReturnPath,
  sourcesConnectPath,
  SERVED_ROOTS,
} from "./landing-model";

const SESSION = "6f1c2a3b-0000-4000-8000-000000000001";
const PROPOSAL = "6f1c2a3b-0000-4000-8000-000000000002";
const ASK = {
  sessionId: SESSION,
  expectedLabel: "Gmail account",
  askFingerprint: "fp1",
};

describe("safeReturnPath", () => {
  it.each([
    ["/accounts?x=1", "/accounts?x=1"],
    ["/review/abc", "/review/abc"],
    ["/", "/"],
  ])("keeps a path this console serves: %s", (raw, out) => {
    expect(safeReturnPath(raw)).toBe(out);
  });

  it.each(["/chat/abc", "/chat/1", "/api/hub/x", "/nowhere"])(
    "drops a same-site path this console does not serve (no Back into a 404, M2): %s",
    (raw) => {
      expect(safeReturnPath(raw)).toBeNull();
    }
  );
  it.each([
    "https://evil.example/",
    "//evil.example/x",
    "/\\evil.example",
    "javascript:alert(1)",
    "chat",
    "/a\nb",
    "/a\\b",
    "/\t/evil.example",
    "",
  ])("drops anything that leaves the site: %j", (raw) => {
    expect(safeReturnPath(raw)).toBeNull();
  });
});

describe("readLandingParams", () => {
  it("reads the whole link", () => {
    const p = readLandingParams(
      new URLSearchParams({
        service: "google-mail",
        session: SESSION,
        label: "Gmail account",
        fp: "fp1",
        proposal: PROPOSAL,
        return: "/review",
      })
    );
    expect(p).toEqual({
      service: "google-mail",
      askId: SESSION,
      ask: ASK,
      proposalId: PROPOSAL,
      returnTo: "/review",
    });
  });

  it("drops a malformed ask, a non-uuid proposal and a foreign return; never guesses", () => {
    const p = readLandingParams({
      service: " google-mail ",
      ask: "not-a-uuid",
      label: "x",
      fp: "y",
      proposal: "p-1",
      return: "https://evil.example",
    });
    expect(p).toEqual({
      service: "google-mail",
      askId: null,
      ask: null,
      proposalId: null,
      returnTo: null,
    });
  });

  it("an ask needs all three parts", () => {
    expect(
      readLandingParams({ service: "s", session: SESSION, label: "L" }).ask
    ).toBeNull();
  });

  it("reads a link built to the lanes' first contract (`ask=`), the same as `session=`", () => {
    // BE-1's `connectNeedsPerson` link: no slot label or fingerprint, so
    // nothing is answered from here, but the person came from Synap AI
    // (`askId`, M2). `/chat/1` is the app's, not this console's: no Back.
    const p = readLandingParams(
      new URLSearchParams(
        "service=gmail&ask=" + SESSION + "&return=%2Fchat%2F1"
      )
    );
    expect(p).toEqual({
      service: "gmail",
      askId: SESSION,
      ask: null,
      proposalId: null,
      returnTo: null,
    });
  });

  it("reads the pod's connectUrl (`session`, `label`, `fp`: the builder's names)", () => {
    const p = readLandingParams(
      new URLSearchParams(
        `service=gmail&session=${SESSION}&label=Gmail%20account&fp=fp1`
      )
    );
    expect(p.askId).toBe(SESSION);
    expect(p.ask).toEqual(ASK);
  });

  it("round-trips the link it builds", () => {
    const path = sourcesConnectPath({
      service: "google-mail",
      ask: ASK,
      proposalId: PROPOSAL,
      returnTo: "/review",
    });
    expect(
      path.startsWith("/sources/add?step=service&service=google-mail")
    ).toBe(true);
    const q = new URLSearchParams(path.split("?")[1]);
    expect(readLandingParams(q)).toEqual({
      service: "google-mail",
      askId: SESSION,
      ask: ASK,
      proposalId: PROPOSAL,
      returnTo: "/review",
    });
    expect(
      readLandingParams(
        new URLSearchParams(
          sourcesConnectPath({ service: "gmail", askId: SESSION }).split("?")[1]
        )
      )
    ).toMatchObject({ askId: SESSION, ask: null });
    expect(
      sourcesConnectPath({ service: "x", returnTo: "https://evil.example" })
    ).toBe("/sources/add?step=service&service=x");
  });

  it("no service named: the start of Add a source, never a broken step", () => {
    expect(sourcesConnectPath({ service: null })).toBe("/sources/add");
    expect(sourcesConnectPath({})).toBe("/sources/add");
  });
});

describe("SERVED_ROOTS is the console's own route table (drift tripwire)", () => {
  const APP = join(fileURLToPath(new URL(".", import.meta.url)), "../../..");
  /** First URL segment of every page.tsx / route.ts under app/, groups dropped. */
  function roots(dir: string, segs: string[] = [], out = new Set<string>()) {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      if (e.isDirectory()) {
        if (e.name.startsWith("_") || e.name === "node_modules") continue;
        const group = /^\(.*\)$/.test(e.name);
        roots(join(dir, e.name), group ? segs : [...segs, e.name], out);
      } else if (/^(page\.tsx|route\.ts)$/.test(e.name)) {
        out.add(segs[0] ?? "");
      }
    }
    return out;
  }
  it("names exactly the roots app/ serves (but `api`, and `/` itself)", () => {
    const derived = [...roots(APP)].filter((r) => r !== "" && r !== "api");
    expect(derived.length).toBeGreaterThan(30);
    expect([...SERVED_ROOTS].sort()).toEqual(derived.sort());
    expect(isServedPath("/")).toBe(true);
  });
});

describe("the redirect writes the pod builder's names", () => {
  it("`session`, never `ask`", () => {
    const q = new URLSearchParams(
      sourcesConnectPath({ service: "gmail", askId: SESSION }).split("?")[1]
    );
    expect(q.get("session")).toBe(SESSION);
    expect(q.has("ask")).toBe(false);
  });
});
