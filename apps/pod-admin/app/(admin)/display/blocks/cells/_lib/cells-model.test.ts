/**
 * Building blocks › Cells' rows: built-in cells from the manifest (aliases left
 * out), custom cells first, where each is used (counted, a floor when a
 * store could not be read, unknown when the read failed: never "not used"),
 * and Retire offered ONLY on a custom cell of one space, the one row the
 * retire door can reach.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { WIDGET_DEFINITIONS } from "@synap-core/types/renderables";
import {
  USES_NAMED,
  builtInCells,
  cellHref,
  cellRows,
  cellsListState,
  lookPartOf,
  schemaProps,
  usesSummary,
  type CustomCellMeta,
  type UsageRead,
} from "./cells-model";

const custom = (
  typeKey: string,
  workspaceId: string | null = "ws-1"
): CustomCellMeta => ({
  typeKey,
  name: typeKey.toUpperCase(),
  description: null,
  workspaceId,
});
const usageOk = (
  usage: Array<{ key: string; kind?: string; names: string[] }>,
  unavailable: Array<{ source: string }> = []
): UsageRead => ({
  read: "ok",
  report: {
    usage: usage.map((u) => ({
      key: u.key,
      kind: u.kind ?? "cell",
      bindings: u.names.map((name) => ({ store: "view", name })),
    })),
    unavailable,
  },
});

describe("builtInCells", () => {
  it("lists every built-in of the manifest once, aliases left out", () => {
    const keys = builtInCells().map((c) => c.typeKey);
    expect(keys.length).toBeGreaterThan(10);
    expect(new Set(keys).size).toBe(keys.length);
    const aliases: string[] = WIDGET_DEFINITIONS.filter((d) => d.aliasOf).map(
      (d) => d.key
    );
    expect(aliases.length).toBeGreaterThan(0);
    expect(keys.filter((k) => aliases.includes(k))).toEqual([]);
    expect(builtInCells().every((c) => c.workspaceId === null)).toBe(true);
  });
});

describe("cellRows", () => {
  const builtIns = [custom("b-list", null), custom("a-chart", null)];

  it("puts custom cells first, then built-ins, each by name", () => {
    const rows = cellRows({
      builtIns,
      custom: [custom("z-mine"), custom("m-mine", null)],
      usage: usageOk([]),
    });
    expect(rows.map((r) => [r.origin, r.key])).toEqual([
      ["custom", "m-mine"],
      ["custom", "z-mine"],
      ["built-in", "a-chart"],
      ["built-in", "b-list"],
    ]);
    expect(new Set(rows.map((r) => r.id)).size).toBe(rows.length);
  });

  it("offers Retire only on a custom cell of one space", () => {
    const rows = cellRows({
      builtIns,
      custom: [custom("in-space", "ws-1"), custom("pod-wide", null)],
      usage: usageOk([]),
    });
    const retirable = Object.fromEntries(rows.map((r) => [r.key, r.retirable]));
    expect(retirable).toEqual({
      "in-space": true,
      "pod-wide": false,
      "a-chart": false,
      "b-list": false,
    });
  });

  it("counts where a cell is used from its cell key only", () => {
    const rows = cellRows({
      builtIns,
      custom: [],
      usage: usageOk([
        { key: "a-chart", names: ["Sales board", "Task"] },
        // A view adapter sharing the name is not this cell.
        { key: "b-list", kind: "view-adapter", names: ["Inbox"] },
      ]),
    });
    const a = rows.find((r) => r.key === "a-chart");
    const b = rows.find((r) => r.key === "b-list");
    expect(a?.usage).toEqual({
      kind: "counted",
      uses: [
        { store: "view", name: "Sales board" },
        { store: "view", name: "Task" },
      ],
      partial: false,
    });
    expect(b?.usage).toEqual({ kind: "counted", uses: [], partial: false });
  });

  it("says a count is a floor when a store could not be read", () => {
    const rows = cellRows({
      builtIns,
      custom: [],
      usage: usageOk([], [{ source: "views" }]),
    });
    expect(rows[0]?.usage).toEqual({
      kind: "counted",
      uses: [],
      partial: true,
    });
  });

  it("never says 'not used' when the usage read failed or is loading", () => {
    for (const usage of [{ read: "failed" }, { read: "loading" }] as const) {
      const rows = cellRows({ builtIns, custom: [], usage });
      expect(rows.every((r) => r.usage.kind === "unknown")).toBe(true);
    }
  });
});

describe("cellsListState: a failed read is never shown as an empty list", () => {
  it("filtered to custom cells, a failed custom read is the list's error", () => {
    expect(
      cellsListState({
        customFailed: true,
        usageFailed: true,
        origin: "custom",
      })
    ).toEqual({ listError: true, customLine: false, usageLine: false });
  });

  it("otherwise the built-ins stay and each failure is a line under them", () => {
    for (const origin of [null, "built-in"] as const) {
      expect(
        cellsListState({ customFailed: true, usageFailed: false, origin })
      ).toEqual({ listError: false, customLine: true, usageLine: false });
      expect(
        cellsListState({ customFailed: false, usageFailed: true, origin })
      ).toEqual({ listError: false, customLine: false, usageLine: true });
    }
    expect(
      cellsListState({ customFailed: false, usageFailed: false, origin: null })
    ).toEqual({ listError: false, customLine: false, usageLine: false });
  });

  it("a project whose spaces could not be read is the list's error, never an empty list", () => {
    expect(
      cellsListState({
        customFailed: false,
        usageFailed: true,
        origin: null,
        whereFailed: true,
      })
    ).toEqual({ listError: true, customLine: false, usageLine: false });
  });

  it("is what the page draws", () => {
    const page = readFileSync(
      fileURLToPath(new URL("../cells-page.tsx", import.meta.url)),
      "utf8"
    );
    expect(page).toMatch(/isError=\{failures\.listError\}/);
    expect(page).toMatch(/failures\.customLine &&/);
    expect(page).toMatch(/failures\.usageLine &&/);
    expect(page).toMatch(/whereFailed: cells\.whereState === "failed"/);
  });
});

describe("usesSummary", () => {
  it(`names the first ${USES_NAMED} and counts the rest`, () => {
    const uses = ["a", "b", "c", "d"].map((name) => ({ store: "view", name }));
    expect(usesSummary(uses)).toEqual({ names: ["a", "b"], more: 2 });
    expect(usesSummary(uses.slice(0, 1))).toEqual({ names: ["a"], more: 0 });
  });
});

describe("the Cells page", () => {
  it("offers Retire only on a cell the model marks retirable, through a confirm", () => {
    const read = (rel: string) =>
      readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");
    // Retire lives on the cell's own page (`cell-item.tsx`), not the list.
    const page = read("./cell-item.tsx");
    const console = read("./cell-console.tsx");
    // The open cell's ⋯ menu holds Retire, only for a retirable row.
    expect(console).toMatch(/\.\.\.\(row\.retirable && admin\s*\?/);
    expect(console).toMatch(/onPress: onRetire/);
    expect(page).toMatch(/onRetire=\{\(\) => setConfirming\(row\)\}/);
    expect(page).toMatch(/<ConfirmModal\b/);
    // The retire door names the cell's own space.
    expect(page).toMatch(/context: \{ workspaceId: row\.workspaceId \}/);
  });
});

describe("a cell's place in a kind's look", () => {
  it("is the card or the detail by what it was made for, else none", () => {
    expect(lookPartOf("entity-card")).toBe("card");
    expect(lookPartOf("entity-detail")).toBe("detail");
    expect(lookPartOf("collection")).toBeNull();
    expect(lookPartOf(null)).toBeNull();
  });

  it("lists the settings its schema declares, nothing for no schema", () => {
    expect(schemaProps({ properties: { title: {}, limit: {} } })).toEqual([
      "title",
      "limit",
    ]);
    expect(schemaProps(null)).toEqual([]);
    expect(schemaProps({ properties: [] })).toEqual([]);
  });
});

describe("cellHref", () => {
  it("is the cell's own page, its key encoded, for a built-in and a custom cell", () => {
    expect(cellHref({ key: "greeting" })).toBe("/open/cell/greeting");
    expect(cellHref({ key: "cell:crm:deal-board" })).toBe(
      "/open/cell/cell%3Acrm%3Adeal-board"
    );
  });

  it("is no door for a key no link can carry", () => {
    expect(cellHref({ key: "not a key/../x" })).toBeNull();
  });
});
