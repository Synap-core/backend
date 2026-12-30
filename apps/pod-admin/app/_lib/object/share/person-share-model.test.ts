/**
 * Share › Person for a view, the pure half: what is said before anything is
 * pressed. Rows that rule something out: an answer about another address is
 * never shown for this one, a failed read is never a guess, a copy names its
 * columns and what it leaves out, live never claims rows the person can't see,
 * and somebody who can't open the view is never told they can.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  ambientCatalogLocale,
  setAmbientCatalogLocale,
  type Locale,
} from "@synap-core/types/i18n";
import { exportT } from "../export/copy";
import {
  copiesReadOf,
  copyOf,
  copyWords,
  inviteLinkPath,
  standingReadOf,
  standingWords,
  validEmail,
  viewShareFailureOf,
  type ViewStanding,
} from "./person-share-model";

let was: Locale;
beforeEach(() => {
  was = ambientCatalogLocale();
  setAmbientCatalogLocale("en");
});
afterEach(() => setAmbientCatalogLocale(was));

const ANA = "ana@x.test";
/** Everything on screen for this standing: what it does, and what a copy holds. */
const words = (standing: ViewStanding, has = false) => {
  const copy = copyOf(standing);
  return [
    ...standingWords(standing, ANA, exportT()),
    ...(copy ? copyWords(copy, has, exportT()) : []),
  ].join(" ");
};
const COPY = {
  rows: 12,
  more: false,
  columns: [
    { key: "title", label: "Title", core: "title" as const },
    { key: "budget", label: "Budget", core: null },
  ],
  leftOut: [],
};

describe("standingWords", () => {
  it("an outsider gets a copy as it is now, with its rows and columns", () => {
    const said = words({ mode: "copy", here: false, copy: COPY });
    expect(said).toBe(
      "ana@x.test is not on your team here: they get a copy as it is now. Rows: 12. Columns: Title, Budget."
    );
  });

  it("says what is cut, what is left out, and what it replaces", () => {
    const said = words(
      {
        mode: "copy",
        here: false,
        copy: { ...COPY, rows: 500, more: true, leftOut: ["Company"] },
      },
      true
    );
    expect(said).toContain("the first 500. The view has more.");
    expect(said).toContain("Not copied");
    expect(said).toContain("Company");
    expect(said).toContain("It replaces the copy they have.");
  });

  it("a member the view can't be opened to live is told apart from an outsider", () => {
    const said = words({ mode: "copy", here: true, copy: COPY });
    expect(said).toContain(
      "ana@x.test is on your team here, but this view is in no space"
    );
    expect(said).not.toContain("is not on your team here");
  });

  it("a teammate sees it live, with how many of these rows, and is sent the link", () => {
    const live = (rows: Extract<ViewStanding, { mode: "live" }>["rows"]) =>
      words({ mode: "live", rows });
    expect(live({ seen: 40, of: 40, more: false })).toBe(
      "ana@x.test is on your team here: they see the live view. They see all the rows you see (40). They aren’t notified: copy the link above and send it to them."
    );
    expect(live({ seen: 12, of: 40, more: false })).toContain(
      "They see 12 of the 40 rows you see."
    );
    expect(live({ seen: 0, of: 40, more: false })).toContain(
      "none of the rows"
    );
    // The first rows only: "all" was not checked.
    const cut = live({ seen: 500, of: 500, more: true });
    expect(cut).toContain("500 of the first 500 rows");
    expect(cut).not.toContain("all the rows");
    // A board with nothing to count, and an empty view, say no number.
    expect(live(null)).not.toMatch(/\d/);
    expect(live({ seen: 0, of: 0, more: false })).not.toContain("none");
  });

  it("somebody who can't open it: what adding them opens, or who can", () => {
    const blocked = {
      mode: "live_blocked" as const,
      copy: null,
      space: { id: "w", name: "Sales" },
    };
    const mine = words({ ...blocked, add: { userId: "u" }, admins: [] });
    expect(mine).toContain("can’t open this view");
    expect(mine).toContain(
      "the Viewer role in Sales: they can read everything in it, not only this view"
    );
    expect(words({ ...blocked, add: null, admins: ["Ada", "Bo"] })).toContain(
      "Ask Ada, Bo to add them to Sales."
    );
    expect(words({ ...blocked, add: null, admins: [] })).toContain(
      "Ask an owner or admin of Sales"
    );
  });

  it("each reason nothing can go has its own sentence", () => {
    const said = (["type", "policy", "filter", "nothing"] as const).map((why) =>
      words({ mode: "no_copy", here: false, why })
    );
    expect(new Set(said).size).toBe(4);
    expect(said[0]).toContain("only a table or a list");
  });
});

describe("standingReadOf", () => {
  const standing: ViewStanding = { mode: "self" };
  const at = (over: Partial<Parameters<typeof standingReadOf>[0]> = {}) =>
    standingReadOf({
      typed: ` ${ANA.toUpperCase()} `,
      asked: ANA,
      data: standing,
      error: null,
      ...over,
    }).state;

  it("an answer about another address is not this one's", () => {
    expect(at()).toBe("read");
    expect(at({ typed: "other@x.test" })).toBe("checking");
    expect(at({ typed: "ana@" })).toBe("none");
  });
  it("asked too often is its own state, never a failure to try again", () => {
    expect(at({ error: { data: { code: "TOO_MANY_REQUESTS" } } })).toBe(
      "often"
    );
  });
  it("a failed read is a failure, even with an old answer in memory", () => {
    expect(at({ error: {} })).toBe("failed");
    expect(at({ data: undefined })).toBe("checking");
  });
});

describe("copiesReadOf, viewShareFailureOf", () => {
  it("a refused read is an answer; a failed one is not", () => {
    const of = (code?: string) =>
      copiesReadOf({ data: undefined, error: { data: { code } } }).state;
    expect(of("FORBIDDEN")).toBe("refused");
    expect(of("INTERNAL_SERVER_ERROR")).toBe("failed");
    expect(copiesReadOf({ data: undefined, error: null }).state).toBe(
      "loading"
    );
  });
  it("only a refusal says nothing was sent", () => {
    expect(viewShareFailureOf({ data: { code: "CONFLICT" } })).toBe("changed");
    expect(viewShareFailureOf({ data: { code: "FORBIDDEN" } })).toBe(
      "notAllowed"
    );
    expect(viewShareFailureOf(new Error("Failed to fetch"))).toBe("unsure");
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
