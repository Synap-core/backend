/**
 * The confirm sheet's rules (`sheet-model.ts`): what is said after a person's
 * decision, to whom, and what a link can never choose.
 *
 * Negative control: with `handoffFor` ignoring `target.trusted`, the
 * "untrusted" cases fail (a message is posted); with `acceptedReturnTo`
 * returning `returnTo` as is, the "outside the registered URIs" case fails
 * (a redirect to an address the app never registered).
 */
import { describe, expect, it, vi } from "vitest";

import {
  acceptedReturnTo,
  handoffFor,
  NO_HANDOFF,
  leaveHandoff,
  performHandoff,
  readSheetParams,
  revisionChanged,
  registeredOrigins,
  returnUrl,
  sheetState,
  type SheetWindow,
} from "./sheet-model";

const ID = "6c1f0a3e-0000-4000-8000-000000000001";
const URIS = [
  "https://app.example.com/auth/callback",
  "https://app.example.com/other",
  "https://staging.example.com/cb",
];
const trusted = { trusted: true as const, redirectUris: URIS };

describe("readSheetParams", () => {
  it("is sheet mode only for sheet=1", () => {
    expect(readSheetParams({})).toBeNull();
    expect(readSheetParams({ sheet: "0" })).toBeNull();
    expect(readSheetParams({ sheet: "true" })).toBeNull();
    expect(
      readSheetParams({ sheet: "1", client_id: "app_x", return_to: "u" })
    ).toEqual({
      clientId: "app_x",
      returnTo: "u",
      expectedRevision: null,
      state: null,
    });
    expect(readSheetParams({ sheet: "1" })).toEqual({
      clientId: null,
      returnTo: null,
      expectedRevision: null,
      state: null,
    });
  });

  it("keeps a well-formed state, drops any other", () => {
    const st = "aB3_-aB3_-aB3_-aB3_";
    expect(readSheetParams({ sheet: "1", state: st })?.state).toBe(st);
    for (const bad of [
      "short",
      "has space in it 1234",
      "x".repeat(129),
      "<script>alert(1)</script>",
    ])
      expect(readSheetParams({ sheet: "1", state: bad })?.state).toBeNull();
  });
});

describe("state: the app's one-time value comes back as is", () => {
  const ST = "s".repeat(24);
  it("rides the message and the redirect of a trusted app", () => {
    const h = handoffFor({
      id: ID,
      status: "approved",
      target: trusted,
      returnTo: URIS[0]!,
      state: ST,
    });
    expect(h.post?.message).toEqual({
      type: "synap:proposal-decided",
      id: ID,
      status: "approved",
      state: ST,
    });
    expect(h.redirect).toBe(
      `${URIS[0]}?synap_proposal=${ID}&status=approved&state=${ST}`
    );
  });
  it("is absent when the link carried none", () => {
    const h = handoffFor({
      id: ID,
      status: "rejected",
      target: trusted,
      returnTo: URIS[0]!,
    });
    expect(h.post?.message).not.toHaveProperty("state");
    expect(h.redirect).not.toContain("state=");
  });
  it("never makes an untrusted app hear anything", () => {
    expect(
      handoffFor({
        id: ID,
        status: "approved",
        target: { trusted: false },
        returnTo: URIS[0]!,
        state: ST,
      })
    ).toEqual({ post: null, redirect: null });
  });
});

describe("registeredOrigins", () => {
  it("is each registered web origin once, never a non-web scheme or garbage", () => {
    expect(
      registeredOrigins([
        ...URIS,
        "myapp://cb",
        "not a url",
        "javascript:alert(1)",
      ])
    ).toEqual(["https://app.example.com", "https://staging.example.com"]);
  });
});

describe("handoffFor: who hears the decision", () => {
  it("an untrusted app hears nothing", () => {
    for (const status of ["approved", "rejected"]) {
      expect(
        handoffFor({
          id: ID,
          status,
          target: { trusted: false },
          returnTo: URIS[0]!,
        })
      ).toEqual(NO_HANDOFF);
    }
  });

  it("an unread or unknown trust hears nothing", () => {
    expect(
      handoffFor({
        id: ID,
        status: "approved",
        target: undefined,
        returnTo: null,
      })
    ).toEqual(NO_HANDOFF);
  });

  it("a trusted app is posted the exact message, to its registered origins only", () => {
    const h = handoffFor({
      id: ID,
      status: "approved",
      target: trusted,
      returnTo: null,
    });
    expect(h.post).toEqual({
      message: { type: "synap:proposal-decided", id: ID, status: "approved" },
      origins: ["https://app.example.com", "https://staging.example.com"],
    });
    expect(h.redirect).toBeNull();
  });

  it("a mismatched origin is never in the list a post may go to", () => {
    const h = handoffFor({
      id: ID,
      status: "rejected",
      target: trusted,
      returnTo: "https://evil.example/cb",
    });
    expect(h.post?.origins).not.toContain("https://evil.example");
    expect(
      h.post?.origins.every((o) => URIS.some((u) => u.startsWith(o)))
    ).toBe(true);
  });

  it("only a decision is reported", () => {
    for (const status of [
      "pending",
      "approval_failed",
      "expired",
      "withdrawn",
    ]) {
      expect(
        handoffFor({ id: ID, status, target: trusted, returnTo: null })
      ).toEqual(NO_HANDOFF);
    }
  });
});

describe("return_to", () => {
  it("is honoured only when it equals a registered redirect URI", () => {
    expect(acceptedReturnTo(URIS[1]!, URIS)).toBe(URIS[1]);
  });

  it("outside the registered URIs is ignored: a prefix, a path, another host, a case change", () => {
    for (const bad of [
      "https://evil.example/cb",
      "https://app.example.com/auth/callback/../x",
      "https://app.example.com/auth/callback?x=1",
      "https://app.example.com",
      "https://APP.example.com/auth/callback",
      "javascript:alert(1)",
      "",
    ]) {
      expect(acceptedReturnTo(bad, URIS), bad).toBeNull();
    }
    const h = handoffFor({
      id: ID,
      status: "approved",
      target: trusted,
      returnTo: "https://evil.example/cb",
    });
    expect(h.redirect).toBeNull();
  });

  it("appends the proposal and the status, keeping the registered query", () => {
    const h = handoffFor({
      id: ID,
      status: "approved",
      target: trusted,
      returnTo: URIS[0]!,
    });
    expect(h.redirect).toBe(`${URIS[0]}?synap_proposal=${ID}&status=approved`);
    expect(returnUrl("https://a.example/cb?x=1", ID, "rejected")).toBe(
      `https://a.example/cb?x=1&synap_proposal=${ID}&status=rejected`
    );
  });

  it("an untrusted app is not redirected either", () => {
    expect(
      handoffFor({
        id: ID,
        status: "approved",
        target: { trusted: false },
        returnTo: URIS[0]!,
      }).redirect
    ).toBeNull();
  });
});

describe("sheetState", () => {
  const base = { id: ID, hasClient: true, target: trusted, returnTo: null };

  it("deciding until the person decided HERE and it landed", () => {
    expect(
      sheetState({ ...base, status: "pending", decidedHere: false })
    ).toEqual({ phase: "deciding" });
    // decided here but the request is not re-read yet: still being sent
    expect(
      sheetState({ ...base, status: "pending", decidedHere: true })
    ).toEqual({ phase: "waiting" });
  });

  it("opened on a decided request: it is told back as already decided", () => {
    const s = sheetState({ ...base, status: "approved", decidedHere: false });
    expect(s.phase).toBe("already");
    expect(s.phase === "already" && s.handoff.post?.message).toEqual({
      type: "synap:proposal-decided",
      id: ID,
      status: "approved",
      already: true,
    });
    // Only approved or rejected go back: an expired request posts nothing.
    const e = sheetState({ ...base, status: "expired", decidedHere: false });
    expect(e).toEqual({
      phase: "already",
      handoff: NO_HANDOFF,
      status: "expired",
    });
    expect(
      sheetState({
        ...base,
        status: "approved",
        decidedHere: false,
        target: undefined,
      })
    ).toEqual({ phase: "waiting" });
    expect(
      sheetState({
        ...base,
        status: "approved",
        decidedHere: false,
        target: { trusted: false },
      })
    ).toEqual({ phase: "already", handoff: NO_HANDOFF, status: "approved" });
  });

  it("says a failed trust read or approval, and sends nothing", () => {
    expect(
      sheetState({
        ...base,
        status: "approved",
        decidedHere: true,
        target: undefined,
        targetFailed: true,
      })
    ).toEqual({ phase: "failed", reason: "send" });
    expect(
      sheetState({ ...base, status: "approval_failed", decidedHere: true })
    ).toEqual({ phase: "failed", reason: "approval" });
  });

  it("waits while the trust read is out, then hands off", () => {
    expect(
      sheetState({
        ...base,
        status: "approved",
        decidedHere: true,
        target: undefined,
      })
    ).toEqual({ phase: "waiting" });
    const s = sheetState({ ...base, status: "approved", decidedHere: true });
    expect(s.phase).toBe("decided");
    expect(s.phase === "decided" && s.handoff.post?.message.status).toBe(
      "approved"
    );
  });

  it("a link with no client_id decides and sends nothing", () => {
    expect(
      sheetState({
        ...base,
        hasClient: false,
        target: undefined,
        status: "rejected",
        decidedHere: true,
      })
    ).toEqual({
      phase: "decided",
      handoff: NO_HANDOFF,
    });
  });
});

describe("performHandoff", () => {
  const win = (opener: boolean) => {
    const post = vi.fn();
    const w: SheetWindow = {
      opener: opener ? { postMessage: post } : null,
      close: vi.fn(),
      location: { assign: vi.fn() },
    };
    return { w, post };
  };

  it("posts to each registered origin and closes", () => {
    const { w, post } = win(true);
    const h = handoffFor({
      id: ID,
      status: "approved",
      target: trusted,
      returnTo: null,
    });
    expect(performHandoff(h, w)).toBe("posted");
    expect(post.mock.calls.map((c) => c[1])).toEqual([
      "https://app.example.com",
      "https://staging.example.com",
    ]);
    expect(post.mock.calls[0]![0]).toEqual({
      type: "synap:proposal-decided",
      id: ID,
      status: "approved",
    });
    expect(w.close).toHaveBeenCalledOnce();
  });

  it("never posts with a wildcard origin", () => {
    const { w, post } = win(true);
    performHandoff(
      handoffFor({
        id: ID,
        status: "approved",
        target: trusted,
        returnTo: null,
      }),
      w
    );
    expect(post.mock.calls.some((c) => c[1] === "*")).toBe(false);
  });

  it("nothing is posted or closed for an untrusted app", () => {
    const { w, post } = win(true);
    expect(
      performHandoff(
        handoffFor({
          id: ID,
          status: "approved",
          target: { trusted: false },
          returnTo: URIS[0]!,
        }),
        w
      )
    ).toBe("none");
    expect(post).not.toHaveBeenCalled();
    expect(w.close).not.toHaveBeenCalled();
    expect(w.location.assign).not.toHaveBeenCalled();
  });

  it("a blocked popup (no opener) goes back to the registered return_to", () => {
    const { w } = win(false);
    const h = handoffFor({
      id: ID,
      status: "rejected",
      target: trusted,
      returnTo: URIS[0]!,
    });
    expect(performHandoff(h, w)).toBe("redirected");
    expect(w.location.assign).toHaveBeenCalledWith(
      `${URIS[0]}?synap_proposal=${ID}&status=rejected`
    );
  });

  it("leaving undecided: `closed` goes only where a decision may go", () => {
    const { w } = win(false);
    const leave = (returnTo: string) =>
      leaveHandoff({ id: ID, target: trusted, returnTo });
    expect(performHandoff(leave(URIS[0]!), w)).toBe("redirected");
    expect(w.location.assign).toHaveBeenCalledWith(
      `${URIS[0]}?synap_proposal=${ID}&status=closed`
    );
    expect(leave("https://elsewhere.example/cb").redirect).toBeNull();
    expect(
      leaveHandoff({ id: ID, target: { trusted: false }, returnTo: URIS[0]! })
    ).toEqual({ post: null, redirect: null });
  });
});

describe("expectedRevision", () => {
  it("reads a whole number, anything else is absent", () => {
    expect(
      readSheetParams({ sheet: "1", expectedRevision: "3" })?.expectedRevision
    ).toBe(3);
    expect(
      readSheetParams({ sheet: "1", expectedRevision: "0" })?.expectedRevision
    ).toBe(0);
    for (const bad of ["-1", "x", "1.5", "", "99999999999"]) {
      expect(
        readSheetParams({ sheet: "1", expectedRevision: bad })
          ?.expectedRevision,
        bad
      ).toBeNull();
    }
  });

  it("says the request changed only when the rendered revision differs", () => {
    expect(revisionChanged(2, 3)).toBe(true);
    expect(revisionChanged(2, 2)).toBe(false);
    expect(revisionChanged(null, 3)).toBe(false);
    expect(revisionChanged(2, undefined)).toBe(false);
  });
});
