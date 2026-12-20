/**
 * The Accounts landing's link and view (`landing-model.ts`): every param is
 * checked (a foreign `return` is never followed), the link round-trips, and
 * each state lands where the design says: an install still to decide draws
 * the proposal, a declined one offers no connect, a connected account says so,
 * anything else is the account's own connect view.
 */
import { describe, expect, it } from "vitest";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  accountsConnectPath,
  installProposalOf,
  isServedPath,
  landingView,
  readLandingParams,
  safeReturnPath,
  SERVED_ROOTS,
  type LandingParams,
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
    const path = accountsConnectPath({
      service: "google-mail",
      ask: ASK,
      proposalId: PROPOSAL,
      returnTo: "/accounts",
    });
    expect(path.startsWith("/accounts/connect?")).toBe(true);
    const q = new URLSearchParams(path.split("?")[1]);
    expect(readLandingParams(q)).toEqual({
      service: "google-mail",
      askId: SESSION,
      ask: ASK,
      proposalId: PROPOSAL,
      returnTo: "/accounts",
    });
    expect(
      readLandingParams(
        new URLSearchParams(
          accountsConnectPath({ service: "gmail", askId: SESSION }).split(
            "?"
          )[1]
        )
      )
    ).toMatchObject({ askId: SESSION, ask: null });
    expect(
      accountsConnectPath({ service: "x", returnTo: "https://evil.example" })
    ).toBe("/accounts/connect?service=x");
  });
});

const params = (over: Partial<LandingParams> = {}): LandingParams => ({
  service: "google-mail",
  askId: SESSION,
  ask: ASK,
  proposalId: null,
  returnTo: null,
  ...over,
});

describe("landingView", () => {
  const notConnected = { kind: "not_connected" } as const;

  it("no service: the link is broken, said", () => {
    expect(
      landingView({
        params: params({ service: null }),
        install: { state: "none" },
        connect: null,
      })
    ).toEqual({ kind: "no_service" });
  });

  it("connected: said, whatever else the link carries", () => {
    expect(
      landingView({
        params: params(),
        install: { state: "none" },
        connect: { kind: "connected", connectionId: "c1" },
      })
    ).toEqual({ kind: "connected", connectionId: "c1" });
  });

  it("not connected: the account's own connect view", () => {
    expect(
      landingView({
        params: params(),
        install: { state: "none" },
        connect: notConnected,
      })
    ).toEqual({ kind: "connect", view: notConnected });
  });

  it.each([
    [{ state: "loading" } as const],
    [{ state: "failed" } as const],
    [{ state: "read", status: "pending" } as const],
    [{ state: "read", status: "approval_failed" } as const],
  ])("an install still to decide draws the proposal first: %j", (install) => {
    expect(
      landingView({
        params: params({ proposalId: PROPOSAL }),
        install,
        connect: notConnected,
      })
    ).toEqual({ kind: "needs_approval", proposalId: PROPOSAL });
  });

  it("an approved install moves on to the account", () => {
    expect(
      landingView({
        params: params({ proposalId: PROPOSAL }),
        install: { state: "read", status: "approved" },
        connect: notConnected,
      })
    ).toEqual({ kind: "connect", view: notConnected });
  });

  it.each(["rejected", "expired", "withdrawn", "reverted"])(
    "a %s install offers nothing to connect",
    (status) => {
      expect(
        landingView({
          params: params({ proposalId: PROPOSAL }),
          install: { state: "read", status },
          connect: notConnected,
        })
      ).toEqual({ kind: "install_declined", proposalId: PROPOSAL });
    }
  );

  it("an account whose install waits (the row's pendingInstall) draws that approval inline, M1", () => {
    // The pod's link never carries `?proposal=`: the row names it.
    expect(
      landingView({
        params: params(),
        install: { state: "none" },
        connect: { kind: "pending_install", proposalIds: [PROPOSAL] },
      })
    ).toEqual({ kind: "needs_approval", proposalId: PROPOSAL });
  });

  it("the install followed from the row, once declined, reads declined (not connect)", () => {
    expect(
      landingView({
        params: params(),
        install: { state: "read", status: "rejected" },
        connect: notConnected,
        proposalId: PROPOSAL,
      })
    ).toEqual({ kind: "install_declined", proposalId: PROPOSAL });
  });
});

describe("installProposalOf: which install the landing follows", () => {
  const OTHER = "6f1c2a3b-0000-4000-8000-000000000003";
  it("the link's first", () => {
    expect(
      installProposalOf({
        params: params({ proposalId: PROPOSAL }),
        connect: { kind: "pending_install", proposalIds: [OTHER] },
        seen: null,
      })
    ).toBe(PROPOSAL);
  });
  it("else the one the row waits on", () => {
    expect(
      installProposalOf({
        params: params(),
        connect: { kind: "pending_install", proposalIds: [OTHER] },
        seen: null,
      })
    ).toBe(OTHER);
  });
  it("else the one already followed (the row no longer names a decided one)", () => {
    expect(
      installProposalOf({
        params: params(),
        connect: { kind: "not_connected" },
        seen: OTHER,
      })
    ).toBe(OTHER);
    expect(
      installProposalOf({
        params: params(),
        connect: { kind: "not_connected" },
        seen: null,
      })
    ).toBeNull();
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

describe("the landing writes the pod builder's names", () => {
  it("`session`, never `ask`", () => {
    const q = new URLSearchParams(
      accountsConnectPath({ service: "gmail", askId: SESSION }).split("?")[1]
    );
    expect(q.get("session")).toBe(SESSION);
    expect(q.has("ask")).toBe(false);
  });
});
