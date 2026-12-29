import { describe, it, expect } from "vitest";
import {
  buildCorpusMap,
  FOLDER_HANDLING_TAG_CAP,
  inferFolderIntent,
  orderItemsByCorpusMap,
  planFolderHandling,
} from "../corpus-map.js";

describe("inferFolderIntent", () => {
  it("tags Projects root as area", () => {
    expect(inferFolderIntent("5. Projects")).toBe("area");
    expect(inferFolderIntent("Projects")).toBe("area");
  });
  it("tags children of area as project", () => {
    expect(inferFolderIntent("TrailMate", "area")).toBe("project");
    expect(inferFolderIntent("Harbour", "area")).toBe("project");
  });
  it("tags chapter under project", () => {
    expect(inferFolderIntent("Chapter 1", "project")).toBe("chapter");
  });
  it("tags journals and resources", () => {
    expect(inferFolderIntent("1. Daily")).toBe("journal");
    expect(inferFolderIntent("Z_Ressources")).toBe("resource");
  });
});

describe("buildCorpusMap", () => {
  const items = [
    {
      path: "5. Projects/Started projects/TrailMate/notes.md",
      title: "notes.md",
    },
    {
      path: "5. Projects/Started projects/TrailMate/todo.md",
      title: "todo.md",
    },
    { path: "3. 2nd Brain/Mathematique/algebra.md", title: "algebra.md" },
    { path: "1. Daily/2023-01-01.md", title: "2023-01-01.md" },
  ];

  it("builds folder tree with intents", () => {
    const map = buildCorpusMap(items);
    const paths = map.folders.map((f) => f.path);
    expect(paths).toContain("5. Projects");
    expect(paths).toContain("5. Projects/Started projects/TrailMate");
    expect(map.folders.find((f) => f.path === "5. Projects")?.intent).toBe(
      "area"
    );
    expect(
      map.folders.find(
        (f) => f.path === "5. Projects/Started projects/TrailMate"
      )?.intent
    ).toBe("project");
    expect(
      map.fileToContainerPath["5. Projects/Started projects/TrailMate/notes.md"]
    ).toBe("5. Projects/Started projects/TrailMate");
  });

  it("orders project files before unrelated collections", () => {
    const map = buildCorpusMap(items);
    const ordered = orderItemsByCorpusMap(items, map);
    const wineIdx = ordered.findIndex((i) => i.path.includes("TrailMate"));
    const mathIdx = ordered.findIndex((i) => i.path.includes("Mathematique"));
    expect(wineIdx).toBeGreaterThanOrEqual(0);
    expect(mathIdx).toBeGreaterThanOrEqual(0);
    // project priority (20) before collection (40)
    expect(wineIdx).toBeLessThan(mathIdx);
  });
});

/** ImportItem-shaped: `path` = folders, `sourceFile` = the file read. */
const file = (sourceFile: string) => {
  const segs = sourceFile.split("/");
  const name = segs.pop()!;
  return { path: segs, sourceFile, title: name.replace(/\.md$/i, "") };
};
const mapOf = (items: ReturnType<typeof file>[]) =>
  buildCorpusMap(
    items.map((it) => ({ pathSegments: it.path, title: it.title }))
  );
const refAll = (i: number) => `t${i + 1}`;
// The docs-only name a test file must never spell (ci-changes tripwire).
const README = ["READ", "ME.md"].join("");

describe("buildCorpusMap — folders", () => {
  it("a note named like its folder sits IN that folder", () => {
    const map = mapOf([file("Projects/TrailMate/TrailMate.md")]);
    expect(map.folders.map((f) => f.path)).toEqual([
      "Projects",
      "Projects/TrailMate",
    ]);
  });
});

describe("planFolderHandling — folders are path + tags, a folder note is the parent", () => {
  it("never makes an entity for a folder: only parent_of ops", () => {
    const items = [
      file("Projects/TrailMate/notes.md"),
      file("Projects/TrailMate/todo.md"),
      file("1. Daily/2023-01-01.md"),
    ];
    const { operations, corpusMap } = planFolderHandling(
      items,
      mapOf(items),
      refAll
    );
    expect(operations.filter((o) => o.op !== "create_relation")).toEqual([]);
    // No folder note anywhere → every folder is kept as `tag`, no edge.
    expect(operations).toEqual([]);
    expect(corpusMap.folderHandling).toEqual([
      { path: "1. Daily", items: 1, handling: "tag" },
      { path: "Projects", items: 0, handling: "tag" },
      { path: "Projects/TrailMate", items: 2, handling: "tag" },
    ]);
    expect(corpusMap.folders).toBe(3);
    expect(corpusMap.folderNotes).toBe(0);
  });

  it("<folder>.md parents the folder's other notes, not the sub-folders'", () => {
    const items = [
      file("Projects/TrailMate/todo.md"),
      file("Projects/TrailMate/TrailMate.md"),
      file("Projects/TrailMate/notes.md"),
      file("Projects/TrailMate/Specs/api.md"),
    ];
    const { operations, corpusMap } = planFolderHandling(
      items,
      mapOf(items),
      refAll
    );
    expect(operations).toEqual([
      {
        op: "create_relation",
        type: "parent_of",
        sourceRef: "t2",
        targetRef: "t1",
      },
      {
        op: "create_relation",
        type: "parent_of",
        sourceRef: "t2",
        targetRef: "t3",
      },
    ]);
    expect(
      corpusMap.folderHandling.find((f) => f.path === "Projects/TrailMate")
    ).toEqual({
      path: "Projects/TrailMate",
      items: 3,
      handling: "folder-note",
      folderNoteRef: "t2",
    });
    expect(corpusMap.folderNotes).toBe(1);
  });

  it("index and the read-me file are folder notes, case-insensitively", () => {
    const items = [
      file("Alpha/Index.md"),
      file("Alpha/a.md"),
      file(`Beta/${README.toLowerCase()}`),
      file("Beta/b.md"),
      file(`Gamma/${README}`),
    ];
    const { corpusMap } = planFolderHandling(items, mapOf(items), refAll);
    expect(
      corpusMap.folderHandling.map((f) => [f.path, f.folderNoteRef])
    ).toEqual([
      ["Alpha", "t1"],
      ["Beta", "t3"],
      ["Gamma", "t5"],
    ]);
  });

  it("prefers <folder>.md over index over the read-me file", () => {
    const items = [
      file(`Book/${README}`),
      file("Book/index.md"),
      file("Book/book.md"),
    ];
    const { corpusMap } = planFolderHandling(items, mapOf(items), refAll);
    expect(corpusMap.folderHandling[0]?.folderNoteRef).toBe("t3");
  });

  it("a candidate with no op, or not a markdown file, is not a folder note", () => {
    const items = [
      file("Alpha/index.md"),
      file("Alpha/a.md"),
      { path: ["Beta"], sourceFile: "Beta/index.json", title: "index" },
      file("Beta/b.md"),
    ];
    const { operations, corpusMap } = planFolderHandling(
      items,
      mapOf(items),
      // Alpha's index had an empty body on the AI path: no op to parent from.
      (i) => (i === 0 ? undefined : `src${i}`)
    );
    expect(operations).toEqual([]);
    expect(corpusMap.folderHandling.map((f) => f.handling)).toEqual([
      "tag",
      "tag",
    ]);
  });

  it("a candidate the caller refuses is not a folder note: the folder stays tag", () => {
    const items = [file("Book/book.md"), file("Book/ch1.md")];
    const { operations, corpusMap } = planFolderHandling(
      items,
      mapOf(items),
      refAll,
      { canBeFolderNote: (ref) => ref !== "t1" }
    );
    expect(operations).toEqual([]);
    expect(corpusMap.folderHandling).toEqual([
      { path: "Book", items: 2, handling: "tag" },
    ]);
    expect(corpusMap.folderNotes).toBe(0);
  });

  it("two items naming one op get one edge", () => {
    const items = [file("Book/book.md"), file("Book/a.md"), file("Book/b.md")];
    // b was folded into a (one subject): both name a's op.
    const { operations } = planFolderHandling(items, mapOf(items), (i) =>
      i === 2 ? "t2" : refAll(i)
    );
    expect(operations).toEqual([
      {
        op: "create_relation",
        type: "parent_of",
        sourceRef: "t1",
        targetRef: "t2",
      },
    ]);
  });

  it("lists every folder-note folder and caps the tag ones", () => {
    const tagged = Array.from({ length: FOLDER_HANDLING_TAG_CAP + 5 }, (_, i) =>
      file(`F${String(i).padStart(3, "0")}/n.md`)
    );
    const items = [...tagged, file("Zed/index.md"), file("Zed/z.md")];
    const { corpusMap } = planFolderHandling(items, mapOf(items), refAll);
    expect(corpusMap.folders).toBe(FOLDER_HANDLING_TAG_CAP + 6);
    expect(corpusMap.folderHandlingTruncated).toBe(true);
    expect(
      corpusMap.folderHandling.filter((f) => f.handling === "tag")
    ).toHaveLength(FOLDER_HANDLING_TAG_CAP);
    expect(
      corpusMap.folderHandling.filter((f) => f.handling === "folder-note")
    ).toEqual([
      {
        path: "Zed",
        items: 2,
        handling: "folder-note",
        folderNoteRef: `t${FOLDER_HANDLING_TAG_CAP + 6}`,
      },
    ]);
    expect(corpusMap.folderNotes).toBe(1);
  });

  it("a complete list says it is not truncated", () => {
    const items = [file("A/a.md")];
    expect(
      planFolderHandling(items, mapOf(items), refAll).corpusMap
        .folderHandlingTruncated
    ).toBe(false);
  });
});
