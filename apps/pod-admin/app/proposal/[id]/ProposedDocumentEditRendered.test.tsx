/**
 * A waiting text edit drawn by the document's own editor (contract 54, plan
 * 8516bc85 slice 2). RENDERED (react-dom/server) with the live read answered
 * here and `RenderedObject` recorded: what the editor is handed (the stored
 * body, the hunks, no room), and every case the diff page draws instead.
 */
import { createElement } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { documentChanges } from "../../_lib/object/content/document-changes-model";

const hoisted = vi.hoisted(() => ({
  read: { current: null as unknown },
  frames: [] as Array<Record<string, unknown>>,
}));

vi.mock("../../../lib/trpc", () => ({
  trpc: {
    documents: { get: { useQuery: () => hoisted.read.current } },
  },
}));

vi.mock("../../_lib/object/content/rendered-object", () => ({
  RenderedObject: (props: Record<string, unknown>) => {
    hoisted.frames.push(props);
    return createElement("div", { "data-frame": "" });
  },
}));

import { ProposedDocumentEditRendered } from "./ProposedDocumentEditRendered";
import type { DocumentHunkReview } from "./DocumentUpdateChanges";

const DOC = "11111111-1111-4111-8111-111111111111";
const LIVE = "# Guide\n\nA one.\n\nB two.\n\nC three.";
const payload = {
  ops: [
    { op: "replace_text", old: "A one.", new: "A uno." },
    { op: "replace_text", old: "C three.", new: "C tres." },
  ],
  preview: [
    {
      sectionId: null,
      title: null,
      before: "A one.\n\nB two.\n\nC three.",
      after: "A uno.\n\nB two.\n\nC tres.",
    },
  ],
  baseRevision: 4,
};
const edit = {
  subject: {
    kind: "document" as const,
    documentId: DOC,
    documentType: "markdown",
  },
  workspaceId: "ws-1",
  title: "Guide",
};
const read = (
  over: { type?: string; content?: string; revision?: number } = {}
) => ({
  isLoading: false,
  error: null,
  data: {
    content: over.content ?? LIVE,
    document: {
      type: over.type ?? "markdown",
      contentRevision: over.revision ?? 4,
    },
  },
});
// What the bar holds: its own hunk review (only its presence matters here).
const bar = {} as unknown as DocumentHunkReview;

const draw = (
  over: {
    payload?: unknown;
    status?: string;
    hunks?: DocumentHunkReview | null;
  } = {}
) => {
  const p = over.payload ?? payload;
  return renderToStaticMarkup(
    <ProposedDocumentEditRendered
      edit={edit}
      payload={p}
      status={over.status ?? "pending"}
      regions={documentChanges(p) ?? []}
      hunks={over.hunks === undefined ? bar : over.hunks}
      replaceDecisions={() => {}}
      readings={<p>THE OTHER READINGS</p>}
    >
      <p data-diff-page="">THE DIFF PAGE</p>
    </ProposedDocumentEditRendered>
  );
};

beforeEach(() => {
  hoisted.frames.length = 0;
  hoisted.read.current = read();
});

describe("ProposedDocumentEditRendered", () => {
  it("hands the editor the stored body and the hunks, with no room, the diff page as its fallback", () => {
    const html = draw();
    expect(html).toContain("data-proposed-document-edit");
    expect(hoisted.frames).toHaveLength(1);
    const f = hoisted.frames[0]!;
    expect(f.subject).toEqual(edit.subject);
    expect(f.workspaceId).toBe("ws-1");
    // No room is joined: the editor reads the stored body, never the live room.
    expect(f).not.toHaveProperty("roomDocumentId");
    expect(f.proposed).toEqual({
      op: "update",
      fields: [],
      content: {
        format: "markdown",
        before: LIVE,
        after: "# Guide\n\nA uno.\n\nB two.\n\nC tres.",
        hunks: [
          { id: "hunk-0", old: "A one.", new: "A uno." },
          { id: "hunk-1", old: "C three.", new: "C tres." },
        ],
      },
    });
    // Old cell / no bundle: `RenderedObject` draws this (`CellByKey`).
    expect(f.fallback).toBeTruthy();
  });

  it("the editor's own size, and the other readings behind More", () => {
    const html = draw();
    expect(hoisted.frames[0]!.fill).toBe(true);
    expect(html).toContain("data-more-readings");
    expect(html).toContain('aria-expanded="false"');
    expect(html).not.toContain("THE OTHER READINGS");
  });

  it("the document moved since the request was drafted, its text still there: whole, in the editor", () => {
    expect(draw()).not.toContain("data-moved-since-draft");
    hoisted.frames.length = 0;
    hoisted.read.current = read({ revision: 5 });
    expect(draw({ hunks: null })).toContain("data-moved-since-draft");
    const content = (
      hoisted.frames[0]!.proposed as { content: Record<string, unknown> }
    ).content;
    expect(content.after).toBe("# Guide\n\nA uno.\n\nB two.\n\nC tres.");
    expect(content).not.toHaveProperty("hunks");
  });

  it("a single change goes whole (no hunks) to the editor", () => {
    const one = {
      ops: [{ op: "replace_text", old: "A one.", new: "A uno." }],
      preview: [
        { sectionId: null, title: null, before: "A one.", after: "A uno." },
      ],
      baseRevision: 4,
    };
    draw({ payload: one, hunks: null });
    const content = (
      hoisted.frames[0]!.proposed as {
        content: Record<string, unknown>;
      }
    ).content;
    expect(content.before).toBe(LIVE);
    expect(content).not.toHaveProperty("hunks");
  });

  describe("the diff page draws instead (no frame mounted)", () => {
    const diff = (html: string) => {
      expect(html).toContain("THE DIFF PAGE");
      expect(html).not.toContain("data-proposed-document-edit");
      expect(hoisted.frames).toHaveLength(0);
    };

    it("a region does not place in the text", () => {
      hoisted.read.current = read({ content: "# Guide\n\nsomething else." });
      diff(draw());
    });
    it("an HTML page", () => {
      hoisted.read.current = read({ type: "html" });
      diff(draw());
    });
    it("the change no longer waits", () => {
      diff(draw({ status: "approved" }));
    });
    it("the request is not a plain text edit", () => {
      diff(
        draw({
          payload: { ...payload, ops: [{ op: "set_title", title: "X" }] },
        })
      );
    });
    it("the bar holds no hunk review to send the hunks", () => {
      diff(draw({ hunks: null }));
    });
    it("the live document is still loading or cannot be read", () => {
      hoisted.read.current = { isLoading: true, error: null, data: undefined };
      diff(draw());
      hoisted.read.current = {
        isLoading: false,
        error: new Error("x"),
        data: undefined,
      };
      diff(draw());
    });
  });
});
