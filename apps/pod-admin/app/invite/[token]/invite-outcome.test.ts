/**
 * The invite page's words and refusal mapping. Each row is one a looser
 * mapping would get wrong: a spent invite read as a red banner, a raw role
 * token, "workspace" instead of the user word, a 409 that is not the
 * account-exists one.
 */
import { describe, expect, it } from "vitest";
import {
  acceptInviteRefusal,
  acceptLabel,
  createAccountRefusal,
  inviteLine,
  inviteSpacesLine,
  inviteTitle,
  isOwnershipSubject,
  joinedHeadline,
  readerLanding,
  sharedRecordHref,
} from "./invite-outcome";

const SPACE = {
  type: "workspace" as const,
  inviterName: "Alice",
  role: "editor",
  workspaceName: "Studio",
};
const POD = { type: "pod" as const, inviterName: "Alice", role: "viewer" };

describe("invite words", () => {
  it("names the space with the user word and the role in words", () => {
    expect(inviteTitle(SPACE)).toBe("Join Studio");
    expect(inviteLine(SPACE)).toBe(
      "Alice invited you to the space Studio as editor."
    );
    expect(inviteLine({ ...SPACE, role: "pod_admin" })).toBe(
      "Alice invited you to the space Studio as pod admin."
    );
  });

  it("a pod invite names the pod", () => {
    expect(inviteTitle(POD)).toBe("Join this pod");
    expect(inviteLine(POD)).toBe("Alice invited you to this pod as viewer.");
  });

  it("the Done headline says what was joined, and where", () => {
    expect(joinedHeadline(SPACE, "lab.pod.synap.live")).toBe(
      "You joined Studio on lab.pod.synap.live"
    );
    expect(joinedHeadline(POD, "lab.pod.synap.live")).toBe(
      "You joined lab.pod.synap.live"
    );
    expect(joinedHeadline(POD, undefined)).toBe("You joined this pod");
  });
});

describe("a record shared by email (project invite)", () => {
  const SHARED = {
    type: "project" as const,
    inviterName: "Alice",
    role: "guest",
    resourceTitle: "Q3 plan",
    resource: { type: "document" as const, id: "d 1" },
  };

  it("names the record, says it is read-only, never 'join'", () => {
    expect(inviteTitle(SHARED)).toBe("Open Q3 plan");
    expect(inviteLine(SHARED)).toBe(
      "Alice shared “Q3 plan” with you. You can read it; you can’t change it."
    );
    expect(joinedHeadline(SHARED, "lab.pod.synap.live")).toBe(
      "You can now read “Q3 plan”"
    );
    expect(acceptLabel(SHARED)).toBe("Accept and open");
    expect(acceptLabel(SPACE)).toBe("Accept and join");
  });

  it("an untitled record still reads as a sentence", () => {
    const untitled = { ...SHARED, resourceTitle: null };
    expect(inviteTitle(untitled)).toBe("Open what was shared with you");
    expect(inviteLine(untitled)).toBe(
      "Alice shared something with you. You can read it; you can’t change it."
    );
  });

  it("one page shared by name reads the same, and lands on that page only", () => {
    const page = {
      type: "page" as const,
      inviterName: "Alice",
      role: "guest",
      resourceTitle: "Q3 plan",
      shareId: "s 1",
    };
    expect(inviteTitle(page)).toBe("Open Q3 plan");
    expect(inviteLine(page)).toBe(inviteLine(SHARED));
    expect(acceptLabel(page)).toBe("Accept and open");
    expect(readerLanding(page)).toBe("/shared/s%201");
    expect(readerLanding(SHARED)).toBe("/open/document/d%201");
    expect(readerLanding(SPACE)).toBeNull();
  });

  it("lands on the signed-in object page, id escaped", () => {
    expect(sharedRecordHref(SHARED.resource)).toBe("/open/document/d%201");
  });
});

describe("acceptInvite refusals", () => {
  const trpcError = (code: string, message = "") => ({
    message,
    data: { code },
  });

  it("maps a spent, expired or misaddressed invite to its page", () => {
    expect(acceptInviteRefusal(trpcError("NOT_FOUND"))).toEqual({
      kind: "not-found",
    });
    expect(
      acceptInviteRefusal(trpcError("BAD_REQUEST", "Invite expired"))
    ).toEqual({ kind: "expired" });
    expect(acceptInviteRefusal(trpcError("FORBIDDEN"))).toEqual({
      kind: "wrong-account",
    });
  });

  it("a BAD_REQUEST that is not the expiry is retried, not called expired", () => {
    expect(
      acceptInviteRefusal(trpcError("BAD_REQUEST", "bad input")).kind
    ).toBe("retry");
  });

  it("no answer at all says the pod was not reached, never a raw message", () => {
    const r = acceptInviteRefusal(new TypeError("Failed to fetch"));
    expect(r).toMatchObject({ kind: "retry" });
    expect(JSON.stringify(r)).not.toContain("Failed to fetch");
  });
});

describe("create-account refusals", () => {
  it("only the ACCOUNT_EXISTS 409 moves to Sign in", () => {
    expect(createAccountRefusal(409, { code: "ACCOUNT_EXISTS" })).toEqual({
      kind: "account-exists",
    });
    expect(createAccountRefusal(409, { error: "x" }).kind).toBe("retry");
  });

  it("maps 404 / 410 / 403 to the invite's pages", () => {
    expect(createAccountRefusal(404, null).kind).toBe("not-found");
    expect(createAccountRefusal(410, null).kind).toBe("expired");
    expect(createAccountRefusal(403, null).kind).toBe("wrong-account");
  });

  it("keeps a 400's own sentence (the field to fix) and hides status codes", () => {
    expect(
      createAccountRefusal(400, {
        error: "Password must be at least 8 characters",
      })
    ).toEqual({
      kind: "retry",
      message: "Password must be at least 8 characters",
    });
    const r = createAccountRefusal(500, { error: "boom" });
    expect(JSON.stringify(r)).not.toMatch(/500|boom|Failed \(/);
    expect(createAccountRefusal(null, null).kind).toBe("retry");
  });
});

describe("an ownership invite (Change the owner)", () => {
  it("is a pod invite with role owner, and nothing else", () => {
    expect(isOwnershipSubject({ type: "pod", role: "owner" })).toBe(true);
    expect(isOwnershipSubject({ type: "pod", role: "admin" })).toBe(false);
    // A space's owner role is not the pod's.
    expect(isOwnershipSubject({ type: "workspace", role: "owner" })).toBe(
      false
    );
  });
});

describe("a pod invite names the spaces it opens", () => {
  it("the spaces by name; none yet; nothing for another invite or a pod that did not say", () => {
    expect(
      inviteSpacesLine({ type: "pod", spaceNames: ["Studio", "Library"] })
    ).toBe("You get into: Studio, Library.");
    expect(
      inviteSpacesLine({
        type: "pod",
        spaces: [
          { name: "Studio", role: "editor" },
          { name: "Money", role: "viewer" },
        ],
      })
    ).toBe("You get into: Studio, Money (view only).");
    expect(inviteSpacesLine({ type: "pod", spaceNames: [] })).toBe(
      "You join the pod first; its people then invite you to their spaces."
    );
    expect(inviteSpacesLine({ type: "pod" })).toBeNull();
    expect(
      inviteSpacesLine({ type: "workspace", spaceNames: ["Studio"] })
    ).toBeNull();
  });
});
