import { describe, expect, it } from "vitest";
import { catalogProblems } from "@synap-core/types/i18n";
import { en, fr } from "../export/copy";
import {
  endDateOf,
  endDateToSend,
  pageInviteOf,
  peopleFailureOf,
  peopleReadOf,
  peopleWhoCanOpen,
  type PageShareListing,
  type PagePerson,
} from "./page-people-model";

const coded = (code: string) => ({ data: { code } });
const person = (status: PagePerson["status"]): PagePerson => ({
  shareId: status,
  email: `${status}@x.io`,
  name: null,
  status,
  inviteId: null,
  versionId: "v1",
  versionNumber: 1,
  behind: false,
  sharedAt: null,
  expiresAt: null,
});
const listing = (people: PagePerson[]): PageShareListing => ({
  latestVersion: null,
  allowed: true,
  people,
  truncated: false,
});

describe("the read", () => {
  it("a refusal is an answer with its reason; any other error is a failure", () => {
    const read = (code: string) =>
      peopleReadOf({ asked: true, data: undefined, error: coded(code) });
    expect(read("FORBIDDEN")).toEqual({ state: "refused", why: "notAllowed" });
    expect(read("BAD_REQUEST")).toEqual({ state: "refused", why: "noSpace" });
    expect(read("INTERNAL_SERVER_ERROR")).toEqual({ state: "failed" });
  });

  it("not asked, and not back yet, are not an empty list", () => {
    expect(
      peopleReadOf({ asked: false, data: undefined, error: null }).state
    ).toBe("idle");
    expect(
      peopleReadOf({ asked: true, data: undefined, error: null }).state
    ).toBe("loading");
  });
});

describe("who can open it", () => {
  it("those who joined or hold an open invitation, not a dead one", () => {
    expect(
      peopleWhoCanOpen({
        state: "read",
        data: listing([
          person("joined"),
          person("invited"),
          person("invite_expired"),
          person("expired"),
        ]),
      })
    ).toBe(2);
  });

  it("is not known, never nobody, until the pod said", () => {
    expect(peopleWhoCanOpen({ state: "loading" })).toBeNull();
    expect(peopleWhoCanOpen({ state: "failed" })).toBeNull();
    expect(
      peopleWhoCanOpen({ state: "refused", why: "notAllowed" })
    ).toBeNull();
  });
});

describe("what an invitation came to", () => {
  const result = (over: Record<string, unknown>) =>
    ({
      status: "created",
      shareId: "s1",
      email: "a@x.io",
      versionId: "v1",
      expiresAt: null,
      frozen: null,
      rowsWritten: 1,
      person: {
        status: "invited",
        inviteId: "i1",
        expiresAt: null,
        emailSent: false,
        emailError: "not yet",
        ...over,
      },
    }) as Parameters<typeof pageInviteOf>[0];

  it("no email sent: the link, once; an email sent is said only when it was", () => {
    expect(pageInviteOf(result({ token: "tok" }), "A@x.io")).toEqual({
      kind: "copyLink",
      email: "a@x.io",
      token: "tok",
    });
    expect(pageInviteOf(result({ emailSent: true }), "a").kind).toBe("emailed");
  });

  it("already invited, already in, or waiting for approval", () => {
    expect(pageInviteOf(result({ status: "already_invited" }), "a").kind).toBe(
      "alreadyInvited"
    );
    expect(pageInviteOf(result({ status: "joined" }), "a").kind).toBe("joined");
    expect(
      pageInviteOf({ status: "proposed", proposalId: "p" }, "a@x.io")
    ).toEqual({ kind: "proposed", email: "a@x.io" });
  });

  it("a share that changed meanwhile is told apart from one that failed", () => {
    expect(peopleFailureOf(coded("CONFLICT"), "invite")).toBe("changed");
    expect(peopleFailureOf(coded("NOT_FOUND"), "act")).toBe("changed");
    expect(peopleFailureOf(new Error("x"), "invite")).toBe("invite");
    expect(peopleFailureOf(new Error("x"), "act")).toBe("act");
  });
});

describe("the end date", () => {
  const now = new Date(2027, 0, 10, 15, 30).getTime();

  it("is the end of the day chosen, today included; none is no date", () => {
    expect(endDateOf("2027-01-10", now)).toEqual({
      ok: true,
      at: new Date(2027, 0, 10, 23, 59, 59, 999),
    });
    expect(endDateOf("", now)).toEqual({ ok: true, at: null });
  });

  it("a past day, or no day at all, is refused", () => {
    expect(endDateOf("2027-01-09", now)).toEqual({ ok: false });
    expect(endDateOf("soon", now)).toEqual({ ok: false });
  });

  it("none typed keeps the one the person has, never lengthens it unsaid", () => {
    const held = new Date(2027, 1, 1);
    const people = [{ ...person("joined"), email: "a@x.io", expiresAt: held }];
    expect(endDateToSend(null, "A@x.io", people, now)).toEqual(held);
    const typed = new Date(2027, 2, 1);
    expect(endDateToSend(typed, "a@x.io", people, now)).toEqual(typed);
    expect(endDateToSend(null, "b@x.io", people, now)).toBeNull();
    // Over already: the pod would refuse it, and this is a new invitation.
    expect(
      endDateToSend(null, "a@x.io", people, held.getTime() + 1)
    ).toBeNull();
  });
});

describe("words", () => {
  it("the French catalog holds every English key and parses", () => {
    expect(catalogProblems({ en, fr })).toEqual([]);
  });
});
