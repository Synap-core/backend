/**
 * What a kept cell version holds (`CELL_VERSION_FIELDS`) is a CLASSIFICATION
 * of every `widget_definitions` column, derived from the table itself: a new
 * column is either kept by every version or withheld with a reason, never
 * dropped by accident. And the 0480 backfill builds the same keys in SQL as
 * the code does (the behavioural half is in `cell-versions.pglite.test.ts`).
 */
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { getTableColumns } from "drizzle-orm";
import { widgetDefinitions } from "@synap/database/schema";
import {
  CELL_VERSION_FIELDS,
  CELL_VERSION_WITHHELD,
  cellVersionDefinition,
} from "./cell-versions.js";

const columns = Object.keys(getTableColumns(widgetDefinitions));
const kept = new Set<string>(CELL_VERSION_FIELDS);
const withheld = new Set<string>(Object.keys(CELL_VERSION_WITHHELD));

describe("cell versions keep a classified field set", () => {
  it("reads the real table (non-vacuous)", () => {
    expect(columns.length).toBeGreaterThanOrEqual(30);
    expect(columns).toContain("rendererSource");
    expect(columns).toContain("liveVersion");
  });

  it("every column of widget_definitions is kept or withheld, never both", () => {
    const unclassified = columns.filter(
      (c) => !kept.has(c) && !withheld.has(c)
    );
    expect(unclassified).toEqual([]);
    expect([...kept].filter((c) => withheld.has(c))).toEqual([]);
  });

  it("names no column the table does not have", () => {
    expect([...kept, ...withheld].filter((c) => !columns.includes(c))).toEqual(
      []
    );
  });

  it("a definition carries every kept field, null when the row has none", () => {
    const def = cellVersionDefinition({
      name: "Deal card",
      rendererSource: "export default () => null;",
    } as never);
    expect(Object.keys(def).sort()).toEqual([...CELL_VERSION_FIELDS].sort());
    expect(def.name).toBe("Deal card");
    expect(def.description).toBeNull();
  });

  it("the 0480 backfill builds the same keys as the code", () => {
    const sql = readFileSync(
      resolve(
        dirname(fileURLToPath(import.meta.url)),
        "../../../../database/migrations/0480_widget_definition_versions.sql"
      ),
      "utf8"
    );
    const body = sql.slice(sql.indexOf("jsonb_build_object("));
    const keys = [
      ...body
        .slice(0, body.indexOf("\n    ),"))
        .matchAll(/^\s+'([A-Za-z0-9]+)',/gm),
    ].map((m) => m[1]);
    expect(keys.length).toBeGreaterThan(10);
    expect(keys.sort()).toEqual([...CELL_VERSION_FIELDS].sort());
  });
});
