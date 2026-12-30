/**
 * Share › Person, the pure half: what the section shows from what was read
 * and sent. Rows that rule something out: no project is never defaulted, a
 * failed read is never a form, the door's refusals map to plain reasons, and
 * what `shares.share` answered maps to ONE outcome each.
 */
import { describe, expect, it } from "vitest";
import {
  inviteLinkPath,
  outcomeOf,
  personSectionView,
  refusalOf,
  validEmail,
} from "./person-share-model";

const idle = { state: "idle" } as const;
const read = (projectId: string | null) =>
  ({ state: "read", projectId }) as const;

describe("personSectionView", () => {
  const base = { opened: true, list: idle, send: idle } as const;
  it("not opened, loading: checking", () => {
    expect(personSectionView({ ...base, opened: false, view: idle }).kind).toBe(
      "checking"
    );
    expect(
      personSectionView({ ...base, view: { state: "loading" } }).kind
    ).toBe("checking");
  });
  it("a failed read is unread, never a form", () => {
    expect(personSectionView({ ...base, view: { state: "failed" } }).kind).toBe(
      "unread"
    );
  });
  it("a view with no project is noProject", () => {
    expect(personSectionView({ ...base, view: read(null) }).kind).toBe(
      "noProject"
    );
  });
  it("a view with a project is the form", () => {
    expect(personSectionView({ ...base, view: read("p") }).kind).toBe("form");
  });
  it("caps the list at three and counts the rest", () => {
    const people = [1, 2, 3, 4, 5].map((n) => ({
      key: `${n}`,
      name: `n${n}`,
      status: "joined" as const,
    }));
    const v = personSectionView({
      ...base,
      view: read("p"),
      list: { state: "read", people, truncated: false },
    });
    expect(v.kind === "form" && [v.shown.length, v.more]).toEqual([3, 2]);
  });
});

describe("refusalOf", () => {
  it("maps the core's words and codes", () => {
    expect(
      refusalOf({
        message:
          "This view is pinned to another project and cannot be shared with this one.",
      })
    ).toBe("pinned");
    expect(
      refusalOf({ message: "x exposure policy y", data: { code: "FORBIDDEN" } })
    ).toBe("policy");
    expect(refusalOf({ message: "inviteEmail is not an email address." })).toBe(
      "email"
    );
    expect(refusalOf({ message: "no", data: { code: "FORBIDDEN" } })).toBe(
      "notAllowed"
    );
    expect(refusalOf(new Error("Failed to fetch"))).toBe("other");
    expect(refusalOf(null)).toBe("other");
  });
});

describe("outcomeOf", () => {
  it("maps each answer of the share door", () => {
    expect(outcomeOf({ status: "proposed" }, "a@b.co")).toEqual({
      kind: "proposed",
      email: "a@b.co",
    });
    expect(
      outcomeOf({ invite: { status: "already_member" } }, "a@b.co")?.kind
    ).toBe("alreadyMember");
    expect(
      outcomeOf({ invite: { status: "already_invited" } }, "a@b.co")?.kind
    ).toBe("alreadyInvited");
    expect(
      outcomeOf({ invite: { status: "invited", emailSent: true } }, "a@b.co")
        ?.kind
    ).toBe("sent");
    expect(
      outcomeOf(
        {
          invite: {
            status: "invited",
            emailSent: false,
            emailError: "off",
            token: "t",
          },
        },
        "a@b.co"
      )
    ).toEqual({
      kind: "copyLink",
      email: "a@b.co",
      token: "t",
      issue: "not_sent",
      why: "off",
    });
  });
  it("an answer with no invite is no outcome (never a fake success)", () => {
    expect(outcomeOf({ status: "created" }, "a@b.co")).toBeNull();
    expect(outcomeOf(null, "a@b.co")).toBeNull();
  });
});

describe("validEmail, inviteLinkPath", () => {
  it("checks the shape", () => {
    expect(validEmail(" a@b.co ")).toBe(true);
    expect(validEmail("a@b")).toBe(false);
    expect(validEmail("")).toBe(false);
  });
  it("encodes the token", () => {
    expect(inviteLinkPath("a/b")).toBe("/invite/a%2Fb");
  });
});
