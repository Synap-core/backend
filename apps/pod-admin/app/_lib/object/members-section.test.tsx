import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

type Read = {
  isLoading?: boolean;
  error?: unknown;
  data?: unknown;
};
/** The pages the stand-in answers, by offset. */
let pages: Record<number, Read> = {};
let labels: Read = {};
/** Pages the section starts with (the "Show more" press, as state it starts from). */
let startPages = 1;
const asked: Array<{ entityId: string; limit: number; offset: number }> = [];

vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react")>();
  return {
    ...actual,
    useState: ((init: unknown) =>
      actual.useState(
        typeof init === "number" ? startPages : init
      )) as typeof actual.useState,
  };
});

vi.mock("../../../lib/trpc", () => ({
  trpc: {
    useQueries: (
      build: (q: {
        relations: {
          members: (input: {
            entityId: string;
            limit: number;
            offset: number;
          }) => { offset: number };
        };
      }) => Array<{ offset: number }>
    ) => {
      const wanted = build({
        relations: {
          members: (input) => {
            asked.push(input);
            return { offset: input.offset };
          },
        },
      });
      return wanted.map((w) => ({
        isLoading: !pages[w.offset],
        isError: Boolean(pages[w.offset]?.error),
        refetch: vi.fn(),
        ...pages[w.offset],
      }));
    },
    relations: {
      listTypes: {
        useQuery: () => ({
          isLoading: false,
          isError: Boolean(labels.error),
          refetch: vi.fn(),
          ...labels,
        }),
      },
    },
  },
}));

import { MembersSection } from "./members-section";

const SELF = "8d6d5a59-16b8-4d33-a4de-8499487e104c";
const uid = (n: number) =>
  `00000000-0000-4000-8000-${n.toString(16).padStart(12, "0")}`;
const member = (n: number, position: number | null, title = `Song ${n}`) => ({
  relationId: uid(1000 + n),
  entityId: uid(n),
  title,
  kind: "entity",
  position,
  fields: [] as Array<{ slug: string; value: unknown }>,
});
const answer = (
  members: ReturnType<typeof member>[],
  total = members.length,
  types = ["contains_item"],
  over: Record<string, unknown> = {}
) => ({
  data: {
    types,
    members,
    total,
    announced: null,
    filling: false,
    fieldDefs: {},
    ...over,
  },
});
const draw = () => renderToStaticMarkup(<MembersSection entityId={SELF} />);

beforeEach(() => {
  pages = {};
  labels = {
    data: { types: [{ type: "contains_item", label: "Songs" }] },
  };
  asked.length = 0;
  startPages = 1;
});

describe("MembersSection", () => {
  it("draws nothing while the first page is read (the page does not jump)", () => {
    expect(draw()).toBe("");
  });

  it("says a failed read failed, with a retry, never 'nothing in it'", () => {
    pages = { 0: { error: new Error("down") } };
    const html = draw();
    expect(html).toContain("The members couldn’t be read.");
    expect(html).toContain("Try again");
    expect(html).not.toContain("Nothing is in it");
  });

  it("is omitted when the record carries no members", () => {
    pages = { 0: answer([], 0, []) };
    expect(draw()).toBe("");
  });

  it("says it is empty when it carries members under a type but none is left", () => {
    pages = { 0: answer([], 0) };
    const html = draw();
    expect(html).toContain("Nothing is in it right now.");
    expect(html).toContain("Songs");
  });

  it("lists the members in order, each a door, numbered from 1", () => {
    pages = { 0: answer([member(1, 0, "First"), member(2, 1, "Second")]) };
    const html = draw();
    expect(html.indexOf("First")).toBeLessThan(html.indexOf("Second"));
    expect(html).toContain(`href="/open/entity/${uid(1)}"`);
    expect(html).toContain(`href="/open/entity/${uid(2)}"`);
    expect(html).toMatch(/>1<\/span>/);
    expect(html).toMatch(/>2<\/span>/);
  });

  it("lists a repeated song at each of its places", () => {
    pages = {
      0: answer([
        member(1, 2, "Again"),
        member(2, 3, "Other"),
        member(1, 16, "Again"),
      ]),
    };
    const html = draw();
    expect(html.match(/Again/g)).toHaveLength(2);
    expect(html).toMatch(/>3<\/span>/);
    expect(html).toMatch(/>17<\/span>/);
  });

  it("a link nobody ordered is listed without a number", () => {
    pages = { 0: answer([member(1, 0, "Synced"), member(2, null, "By hand")]) };
    const html = draw();
    expect(html.indexOf("Synced")).toBeLessThan(html.indexOf("By hand"));
  });

  it("shows 50 rows and offers the rest, with how many are shown of how many", () => {
    const first = Array.from({ length: 50 }, (_, i) => member(i + 1, i));
    pages = { 0: answer(first, 130) };
    const html = draw();
    expect(html.match(/<li /g)).toHaveLength(50);
    expect(html).toContain("Show more (50 of 130)");
    expect(asked).toEqual([{ entityId: SELF, limit: 50, offset: 0 }]);
  });

  it("says exactly how many it holds, never '99+'", () => {
    const first = Array.from({ length: 50 }, (_, i) => member(i + 1, i));
    pages = { 0: answer(first, 6430, undefined, { announced: 6430 }) };
    const html = draw();
    expect(html).toContain(">6,430<");
    expect(html).not.toContain("99+");
    expect(html).not.toContain("so far");
  });

  it("while it fills, the count is a part of the service's own total", () => {
    const first = Array.from({ length: 50 }, (_, i) => member(i + 1, i));
    const filling = { filling: true, announced: 6430 };
    pages = { 0: answer(first, 1000, undefined, filling) };
    expect(draw()).toContain("1,000 of 6,430 so far");
    // No total said, or one already passed: only what is here.
    pages = { 0: answer(first, 1000, undefined, { filling: true }) };
    expect(draw()).toContain(">1,000 so far<");
    pages = {
      0: answer(first, 1000, undefined, { filling: true, announced: 900 }),
    };
    expect(draw()).toContain(">1,000 so far<");
  });

  it("one never read says its members have not arrived, by the link type's word, never that it is empty", () => {
    pages = { 0: answer([], 0, undefined, { filling: true }) };
    const html = draw();
    expect(html).toContain("Its songs have not arrived yet.");
    expect(html).not.toContain("Nothing is in it");
  });

  it("a row shows its kind's own fields, a length of time as one; a row with none draws no column", () => {
    const fieldDefs = {
      entity: [
        { id: "a", slug: "artist", valueType: "string", displayOrder: 0 },
        {
          id: "d",
          slug: "durationSeconds",
          valueType: "number",
          displayOrder: 1,
          uiHints: { label: "Duration" },
        },
      ],
    };
    const full = {
      ...member(1, 0),
      fields: [
        { slug: "artist", value: "Ana" },
        { slug: "durationSeconds", value: 215.4 },
      ],
    };
    pages = { 0: answer([full, member(2, 1)], 2, undefined, { fieldDefs }) };
    const html = draw();
    expect(html).toContain(">Ana<");
    expect(html).toContain(">3m 35s<");
    expect(html).toContain('title="Duration: 3m 35s"');
    expect(html.match(/data-member-facts/g)).toHaveLength(1);
  });

  it("a length of time never shrinks beside a long text; the text is what gives way", () => {
    const fieldDefs = {
      entity: [
        { id: "a", slug: "artist", valueType: "string", displayOrder: 0 },
        {
          id: "d",
          slug: "durationSeconds",
          valueType: "number",
          displayOrder: 1,
          uiHints: { label: "Duration" },
        },
      ],
    };
    const long = {
      ...member(1, 0),
      fields: [
        { slug: "artist", value: "A very long artist name, ".repeat(8) },
        { slug: "durationSeconds", value: 215.4 },
      ],
    };
    pages = { 0: answer([long], 1, undefined, { fieldDefs }) };
    const html = draw();
    expect(html).toMatch(/class="shrink-0 whitespace-nowrap"[^>]*>3m 35s</);
    expect(html).toMatch(/class="min-w-0 truncate"[^>]*>A very long artist/);
  });

  it("with every member shown, offers nothing more", () => {
    pages = { 0: answer([member(1, 0)], 1) };
    expect(draw()).not.toContain("Show more");
  });

  it("names the section by the link type's own word, else 'Members'", () => {
    pages = { 0: answer([member(1, 0)]) };
    expect(draw()).toContain("Songs");
    labels = { error: new Error("no vocabulary") };
    expect(draw()).toContain("Members");
  });

  it("a failed 'Show more' keeps the rows already read and says so under them, with its retry", () => {
    startPages = 2;
    const first = Array.from({ length: 50 }, (_, i) => member(i + 1, i));
    pages = { 0: answer(first, 130), 50: { error: new Error("down") } };
    const html = draw();
    expect(html.match(/<li /g)).toHaveLength(50);
    expect(html).toContain("The next members couldn’t be read.");
    expect(html).toContain("Try again");
    expect(html).not.toContain("The members couldn’t be read.");
  });

  it("names a row's kind only when the rows hold more than one kind", () => {
    pages = { 0: answer([member(1, 0), member(2, 1)]) };
    expect(draw()).not.toMatch(/shrink-0 type-meta text-foreground\/50/);
    const other = { ...member(3, 2), kind: "person" };
    pages = { 0: answer([member(1, 0), other]) };
    expect(draw()).toMatch(/shrink-0 type-meta text-foreground\/50/);
  });
});
