/**
 * The version list hands out references only, as the version preview does.
 *
 * A version saved before a board kept references holds a copy of each placed
 * record (title, properties, status). `whiteboards.listVersions` returned the
 * rows as stored, so that copy reached the board's owner even for a record
 * they may not open (placed by a colleague). Now each row's content goes
 * through `boardBodyReferences`, the rule every other board read follows.
 *
 * Seams mocked: the view, version and document rows.
 */
import { describe, expect, it, vi } from "vitest";

const USER = "0aaaaaaa-0000-4000-8000-000000000001";
const VIEW = "1b1b1b1b-0000-4000-8000-0000000000aa";
const DOC = "2c2c2c2c-0000-4000-8000-0000000000bb";

const OLD_BOARD = JSON.stringify({
  store: {
    "shape:a": {
      id: "shape:a",
      type: "entityCard",
      parentId: "page:p",
      props: {
        w: 240,
        h: 160,
        entityId: "e1",
        entityType: "person",
        profileId: "p1",
        title: "COPY",
        properties: { pay: "COPY" },
        status: "COPY",
      },
    },
  },
});

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@synap/database")>();
  return {
    ...actual,
    db: {
      query: {
        views: {
          findFirst: async () => ({ id: VIEW, userId: USER, documentId: DOC }),
        },
        documentVersions: {
          findMany: async () => [
            { id: "v1", documentId: DOC, version: 2, content: OLD_BOARD },
            { id: "v2", documentId: DOC, version: 1, content: "yjs:AAAA COPY" },
          ],
        },
        documents: {
          findFirst: async () => ({ currentVersion: 2, lastSavedVersion: 2 }),
        },
      },
    },
  };
});

vi.mock("../utils/split-brain-service.js", () => ({
  isPodReadOnly: async () => false,
}));
vi.mock("@synap/jobs", () => ({ getBoss: () => ({ send: async () => null }) }));

const { whiteboardsRouter } = await import("./whiteboards.js");
const caller = () =>
  whiteboardsRouter.createCaller({
    authenticated: true,
    userId: USER,
  } as never);

describe("whiteboards.listVersions", () => {
  it("hands out no copy of a placed record, only its reference", async () => {
    const { versions } = await caller().listVersions({ viewId: VIEW });
    expect(versions).toHaveLength(2);
    for (const v of versions) expect(v.content).not.toContain("COPY");
    const card = JSON.parse(versions[0]!.content).store["shape:a"];
    expect(card.props).toEqual({
      w: 240,
      h: 160,
      entityId: "e1",
      entityType: "person",
      profileId: "p1",
    });
    // Unreadable or legacy editor state is never handed out as it is.
    expect(versions[1]!.content).toBe("{}");
  });
});
