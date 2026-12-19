/**
 * The Accounts landing's link and view (`landing-model.ts`): every param is
 * checked (a foreign `return` is never followed), the link round-trips, and
 * each state lands where the design says: an install still to decide draws
 * the proposal, a declined one offers no connect, a connected account says so,
 * anything else is the account's own connect view.
 */
import { describe, expect, it } from "vitest";
import {
  accountsConnectPath,
  landingView,
  readLandingParams,
  safeReturnPath,
  type LandingParams,
} from "./landing-model";

const SESSION = "6f1c2a3b-0000-4000-8000-000000000001";
const PROPOSAL = "6f1c2a3b-0000-4000-8000-000000000002";
const ASK = { sessionId: SESSION, expectedLabel: "Gmail account", askFingerprint: "fp1" };

describe("safeReturnPath", () => {
  it.each([
    ["/chat/abc", "/chat/abc"],
    ["/accounts?x=1", "/accounts?x=1"],
  ])("keeps a path on this site: %s", (raw, out) => {
    expect(safeReturnPath(raw)).toBe(out);
  });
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
        ask: SESSION,
        label: "Gmail account",
        fp: "fp1",
        proposal: PROPOSAL,
        return: "/chat/1",
      })
    );
    expect(p).toEqual({
      service: "google-mail",
      ask: ASK,
      proposalId: PROPOSAL,
      returnTo: "/chat/1",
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
      ask: null,
      proposalId: null,
      returnTo: null,
    });
  });

  it("an ask needs all three parts", () => {
    expect(
      readLandingParams({ service: "s", ask: SESSION, label: "L" }).ask
    ).toBeNull();
  });

  it("reads the pod's connectUrl (service, ask, return: the fixed contract)", () => {
    // BE-1's `connectNeedsPerson` link: no slot label or fingerprint, so
    // nothing is answered from here; the account connects and Back returns.
    const p = readLandingParams(
      new URLSearchParams("service=gmail&ask=" + SESSION + "&return=%2Fchat%2F1")
    );
    expect(p).toEqual({
      service: "gmail",
      ask: null,
      proposalId: null,
      returnTo: "/chat/1",
    });
  });

  it("round-trips the link it builds", () => {
    const path = accountsConnectPath({
      service: "google-mail",
      ask: ASK,
      proposalId: PROPOSAL,
      returnTo: "/chat/1",
    });
    expect(path.startsWith("/accounts/connect?")).toBe(true);
    const q = new URLSearchParams(path.split("?")[1]);
    expect(readLandingParams(q)).toEqual({
      service: "google-mail",
      ask: ASK,
      proposalId: PROPOSAL,
      returnTo: "/chat/1",
    });
    expect(
      accountsConnectPath({ service: "x", returnTo: "https://evil.example" })
    ).toBe("/accounts/connect?service=x");
  });
});

const params = (over: Partial<LandingParams> = {}): LandingParams => ({
  service: "google-mail",
  ask: ASK,
  proposalId: null,
  returnTo: "/chat/1",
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
});
