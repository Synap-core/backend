import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { catalogProblems } from "@synap-core/types/i18n";
import { en, fr } from "../export/copy";
import {
  REFUSAL_WORDS,
  endDateOf,
  endDateToSend,
  heldEndOf,
  pageInviteOf,
  peopleCountOf,
  peopleFailureOf,
  peopleReadOf,
  type PageShareListing,
  type PagePerson,
} from "./page-people-model";

const coded = (code: string, message = "") => ({ message, data: { code } });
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
  const everyone = listing([
    person("joined"),
    person("invited"),
    person("invite_expired"),
    person("expired"),
  ]);

  it("those who joined; an open invitation is counted apart, a dead one not at all", () => {
    expect(peopleCountOf({ state: "read", data: everyone })).toEqual({
      joined: 1,
      invited: 1,
    });
  });

  it("nobody, once the space shares with nobody outside it: the pod refuses each open", () => {
    expect(
      peopleCountOf({ state: "read", data: { ...everyone, allowed: false } })
    ).toEqual({ joined: 0, invited: 0 });
  });

  it("is not known, never nobody, until the pod said; a page in no space reaches nobody by name", () => {
    expect(peopleCountOf({ state: "loading" })).toBeNull();
    expect(peopleCountOf({ state: "failed" })).toBeNull();
    expect(peopleCountOf({ state: "refused", why: "notAllowed" })).toBeNull();
    expect(peopleCountOf({ state: "refused", why: "noSpace" })).toEqual({
      joined: 0,
      invited: 0,
    });
  });
});

describe("what an invitation came to", () => {
  const result = (
    over: Record<string, unknown>,
    accessEnds: Date | null = null
  ) =>
    ({
      status: "created",
      shareId: "s1",
      email: "a@x.io",
      versionId: "v1",
      expiresAt: accessEnds,
      frozen: null,
      rowsWritten: 1,
      person: {
        status: "invited",
        inviteId: "i1",
        expiresAt: null,
        emailSent: false,
        emailError: "not yet",
        emailIssue: "not_sent",
        ...over,
      },
    }) as Parameters<typeof pageInviteOf>[0];

  it("no email sent: the link, once; an email sent is said only when it was", () => {
    expect(pageInviteOf(result({ token: "tok" }), "A@x.io")).toEqual({
      kind: "copyLink",
      issue: "not_sent",
      email: "a@x.io",
      token: "tok",
      until: null,
    });
    expect(
      pageInviteOf(result({ emailSent: true, token: "tok" }), "a@x.io")
    ).toEqual({ kind: "emailed", email: "a@x.io", token: "tok" });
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

  it("the link works until the invitation or their access ends, whichever is first", () => {
    const [soon, week] = [new Date(2027, 0, 2), new Date(2027, 0, 7)];
    const untilOf = (invite: Date | null, access: Date | null) =>
      pageInviteOf(result({ expiresAt: invite }, access), "a");
    expect(untilOf(week, soon)).toMatchObject({ until: soon });
    expect(untilOf(soon, week)).toMatchObject({ until: soon });
    expect(untilOf(week, null)).toMatchObject({ until: week });
  });
});

describe("why an act did not land", () => {
  it("each refusal keeps its reason", () => {
    const why = (code: string, words: string) =>
      peopleFailureOf(coded(code, `x ${words}.`));
    expect(why("CONFLICT", "")).toBe("changed");
    expect(why("NOT_FOUND", "")).toBe("changed");
    expect(why("FORBIDDEN", REFUSAL_WORDS.policy)).toBe("policy");
    expect(why("FORBIDDEN", "Only the page's owner")).toBe("notAllowed");
    expect(why("BAD_REQUEST", REFUSAL_WORDS.version)).toBe("version");
    expect(why("BAD_REQUEST", REFUSAL_WORDS.otherVersion)).toBe("version");
    expect(why("BAD_REQUEST", REFUSAL_WORDS.ended)).toBe("ended");
    expect(why("BAD_REQUEST", REFUSAL_WORDS.until)).toBe("until");
    expect(why("BAD_REQUEST", REFUSAL_WORDS.email)).toBe("email");
    expect(why("BAD_REQUEST", '"path": ["email"]')).toBe("email");
  });

  it("no answer, or a fault, is never said to have changed nothing", () => {
    expect(peopleFailureOf(new Error("Failed to fetch"))).toBe("unsure");
    expect(peopleFailureOf(coded("INTERNAL_SERVER_ERROR"))).toBe("unsure");
    expect(peopleFailureOf(null)).toBe("unsure");
  });

  it("the words looked for are the pod's own", () => {
    const door = readFileSync(
      fileURLToPath(
        new URL(
          "../../../../../../packages/api/src/services/sharing/page-share.ts",
          import.meta.url
        )
      ),
      "utf8"
    );
    for (const words of Object.values(REFUSAL_WORDS)) {
      expect(door, words).toContain(words);
    }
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

  it("none typed keeps the one the person has, unless no end was asked for", () => {
    const held = new Date(2027, 1, 1);
    const typed = new Date(2027, 2, 1);
    const send = (over: Partial<Parameters<typeof endDateToSend>[0]>) =>
      endDateToSend({ typed: null, held, noEnd: false, ...over });
    expect(send({})).toEqual(held);
    expect(send({ typed })).toEqual(typed);
    expect(send({ noEnd: true })).toBeNull();
    expect(send({ held: null })).toBeNull();
  });

  it("the date they have: found by address, and only while it is ahead", () => {
    const held = new Date(2027, 1, 1);
    const people = [{ ...person("joined"), email: "a@x.io", expiresAt: held }];
    expect(heldEndOf(" A@x.io ", people, now)).toEqual(held);
    expect(heldEndOf("b@x.io", people, now)).toBeNull();
    // Over already: the pod would refuse it, and this is a new invitation.
    expect(heldEndOf("a@x.io", people, held.getTime() + 1)).toBeNull();
  });
});

describe("words", () => {
  it("the French catalog holds every English key and parses", () => {
    expect(catalogProblems({ en, fr })).toEqual([]);
  });
});
