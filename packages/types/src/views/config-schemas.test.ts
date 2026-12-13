import { describe, expect, it } from "vitest";
import {
  getConfigSchemaForViewType,
  validateViewConfig,
} from "./config-schemas.js";

describe("Bento view config — agent-authored blocks survive the create gate", () => {
  it("accepts the widget/view block shape views.create stores on a proposal", () => {
    expect(
      validateViewConfig("bento", {
        layout: "bento",
        blocks: [
          {
            id: "pd-header",
            kind: "widget",
            widgetType: "section-header",
            pos: { x: 0, y: 0, w: 12, h: 2 },
            config: { title: "Product development" },
          },
          {
            id: "pd-apps",
            kind: "view",
            viewId: "57d3c9a4-b4a1-46f7-ac20-644e22c8e630",
            pos: { x: 0, y: 4, w: 6, h: 8 },
          },
        ],
      }).valid
    ).toBe(true);
  });

  it("rejects an empty object so a stripped proposal cannot look valid", () => {
    expect(validateViewConfig("bento", {}).valid).toBe(false);
  });
});

describe("Sheet view config schema", () => {
  it("registers the Sheet render schema on the API config-validation door", () => {
    expect(getConfigSchemaForViewType("sheet")).not.toBeNull();
    expect(
      validateViewConfig("sheet", {
        sheetSurface: "canvas",
        sheetBlocks: [
          {
            id: "primary-table",
            kind: "table",
            source: "current-view",
            position: { x: 0, y: 0, w: 9, h: 11 },
          },
        ],
      }).valid
    ).toBe(true);
  });

  it("rejects an invalid Sheet block position before a view config is written", () => {
    expect(
      validateViewConfig("sheet", {
        sheetBlocks: [
          {
            id: "outside-canvas",
            kind: "note",
            content: "Invalid",
            position: { x: -1, y: 0, w: 4, h: 4 },
          },
        ],
      }).valid
    ).toBe(false);
  });

  it("accepts global axis dimensions but rejects ambiguous placement writes", () => {
    expect(
      validateViewConfig("sheet", {
        sheetGridDimensions: {
          columnWidths: { 0: 240, 5: 180 },
          rowHeights: { 2: 56 },
        },
      }).valid
    ).toBe(true);
    expect(
      validateViewConfig("sheet", {
        sheetBlocks: [
          {
            id: "ambiguous-placement",
            kind: "note",
            content: "Never persist two coordinate systems",
            range: {
              start: { row: 0, column: 0 },
              end: { row: 1, column: 1 },
            },
            position: { x: 3, y: 3, w: 2, h: 2 },
          },
        ],
      }).valid
    ).toBe(false);
  });
});

describe("Map view config (lane map reads these keys)", () => {
  it("is registered for `map` and takes the six keys", () => {
    expect(getConfigSchemaForViewType("map")).not.toBeNull();
    expect(
      validateViewConfig("map", {
        latitudeField: "lat",
        longitudeField: "lng",
        locationField: "address",
        colorField: "status",
        sizeField: "amount",
        showRoutes: true,
      }).valid
    ).toBe(true);
    expect(validateViewConfig("map", {}).valid).toBe(true);
  });

  // Catches: a map config written with the wrong value types reaching the board.
  it("refuses a key of the wrong type", () => {
    expect(validateViewConfig("map", { showRoutes: "yes" }).valid).toBe(false);
    expect(validateViewConfig("map", { latitudeField: 12 }).valid).toBe(false);
  });

  it("keeps an undeclared key as written, like every view config (not strict)", () => {
    expect(
      validateViewConfig("map", { locationField: "city", zoom: 4 }).valid
    ).toBe(true);
  });
});

describe("how strict the config schemas are (the create and update doors' check)", () => {
  // A live table's config: `sort` is not declared on the table schema
  // (it declares `defaultSort`), `visibleColumns` is.
  const liveTable = {
    sort: [{ property: "title", direction: "asc" }],
    visibleColumns: ["title", "status"],
  };

  it("accepts an undeclared key: the doors store the config as sent, so it is kept", () => {
    expect(validateViewConfig("table", liveTable).valid).toBe(true);
  });

  it("refuses a declared key of the wrong shape", () => {
    expect(
      validateViewConfig("table", { ...liveTable, visibleColumns: "title" })
        .valid
    ).toBe(false);
  });

  it("a type with no schema takes any config", () => {
    expect(getConfigSchemaForViewType("zoom_map")).toBeNull();
    expect(validateViewConfig("zoom_map", { anything: 1 }).valid).toBe(true);
  });
});

describe("the map's config keys are one list", () => {
  it("the map view's config fields are the schema's keys", async () => {
    const { MapViewConfigSchema } = await import("./config-schemas.js");
    const { VIEW_BY_KEY } = await import("../renderables/views.js");
    expect(VIEW_BY_KEY.map!.configSchema.map((f) => f.key).sort()).toEqual(
      Object.keys(MapViewConfigSchema.shape).sort()
    );
  });
});

describe("Calendar view config: how it opens (lane calendar reads `layout`)", () => {
  it("takes month, week, day or agenda", () => {
    for (const layout of ["month", "week", "day", "agenda"])
      expect(validateViewConfig("calendar", { layout }).valid).toBe(true);
  });

  it("refuses any other layout, and keeps the legacy defaultView as written", () => {
    expect(validateViewConfig("calendar", { layout: "year" }).valid).toBe(
      false
    );
    expect(
      validateViewConfig("calendar", { defaultView: "timeGridWeek" }).valid
    ).toBe(true);
  });
});

describe("Map view config: what it is drawn on (`basemap`)", () => {
  it("takes blank, outline or none, and refuses anything else (tiles waits for its relay)", () => {
    for (const basemap of ["blank", "outline", "none"])
      expect(validateViewConfig("map", { basemap }).valid).toBe(true);
    expect(validateViewConfig("map", { basemap: "tiles" }).valid).toBe(false);
    expect(validateViewConfig("map", { basemap: "satellite" }).valid).toBe(
      false
    );
  });
});
