/**
 * The AI path's imported note carries its folder path, as the default path's
 * does (decision 1ca54306: a folder is path data, never an entity).
 *
 * Before: the deep path's source note (`src<i>`, the imported note itself)
 * carried only `tags`, so a note structured with AI lost where it lived.
 *
 * Driven from the REAL adapter (`adaptItems`) through the REAL deep builder,
 * with the model seam stubbed.
 */
import { describe, it, expect } from "vitest";
import { adaptItems } from "../import-adapters.js";
import {
  deepStructureImportItems,
  type StructureCapableClient,
} from "../import-deep.js";

describe("deep import path — the imported note keeps its folder", () => {
  it("sets `folder` on the source note, and none at the vault root", async () => {
    const client: StructureCapableClient = {
      async structure() {
        return { entities: [], relations: [] };
      },
    };
    const res = await deepStructureImportItems(
      adaptItems("obsidian", [
        { path: "Projects/TrailMate/todo.md", content: "Ship it. #launch" },
        { path: "loose.md", content: "At the root." },
      ]),
      client,
      { validSlugs: new Set(["note"]) },
      { logger: { warn: () => {} } }
    );
    const byTitle = Object.fromEntries(
      res.operations.flatMap((o) =>
        o.op === "create_entity" && o.ref?.startsWith("src")
          ? [[o.title ?? "", o.properties ?? {}] as const]
          : []
      )
    );
    expect(byTitle.todo).toEqual({
      folder: "Projects/TrailMate",
      tags: ["launch"],
    });
    expect(byTitle.loose).toEqual({});
  });
});
