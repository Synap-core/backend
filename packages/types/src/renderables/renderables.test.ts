import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import { join, posix } from "node:path";
import {
  BUILTIN_PACKAGE_IDS,
  CONTENT_KINDS,
  VIEW_DEFINITIONS,
  VIEW_TYPE_KEYS,
  WIDGET_BY_KEY,
  WIDGET_DEFINITIONS,
  WIDGET_TYPE_KEYS,
  configFieldsToJsonSchema,
  exampleEmbedProps,
  fallbackFor,
  isAiPlaceable,
  isBuiltinRenderableKey,
  isDocumentEmbeddable,
  isInstalledRenderableKey,
  missingRequiredConfig,
  placementsFor,
  renderRenderableFallback,
  requiredConfigFor,
} from "./index.js";
import { describeEmbed } from "./embed-model.js";
import {
  ATTENTION_CLASSES,
  LENS_SECTION_EMPTY_ANSWERS,
  LENS_SECTION_ORDER,
} from "../lens/index.js";

describe("renderables catalog", () => {
  it("every catalog widget key is a declared WidgetTypeKey", () => {
    expect(WIDGET_DEFINITIONS.length).toBeGreaterThan(70);
    const declared = new Set<string>(WIDGET_TYPE_KEYS);
    for (const def of WIDGET_DEFINITIONS) expect(declared).toContain(def.key);
  });

  it("the only declared keys WITHOUT a catalog entry are the known uncatalogued three", () => {
    // capture-flow is registered but never offered; welcome/welcome-header are
    // retired (saved templates still name them). A new key must get an entry.
    const uncatalogued = WIDGET_TYPE_KEYS.filter((k) => !WIDGET_BY_KEY[k]);
    expect([...uncatalogued].sort()).toEqual(
      ["capture-flow", "welcome", "welcome-header"].sort()
    );
  });

  it("every view definition key is a declared ViewTypeKey and vice versa", () => {
    expect(VIEW_DEFINITIONS.map((v) => v.key).sort()).toEqual(
      [...VIEW_TYPE_KEYS].sort()
    );
  });

  it("aliases point at a real catalog entry", () => {
    for (const def of WIDGET_DEFINITIONS) {
      if (def.aliasOf) expect(WIDGET_BY_KEY[def.aliasOf]).toBeDefined();
    }
  });

  it("package fields name a real built-in package", () => {
    const ids = new Set<string>(BUILTIN_PACKAGE_IDS);
    const withPackage = WIDGET_DEFINITIONS.filter((d) => d.package);
    expect(withPackage.length).toBeGreaterThan(60);
    for (const def of withPackage) expect(ids).toContain(def.package);
  });

  it("curated requiredConfig keys are real config fields (catches typos)", () => {
    const curated = WIDGET_DEFINITIONS.filter(isAiPlaceable);
    // The 18 keys the old compose catalog admitted must all stay placeable.
    for (const key of [
      "section-header",
      "stat-card",
      "entity-count",
      "entity-list",
      "entity-gallery",
      "entity-card",
      "entity-spotlight",
      "view",
      "view-table",
      "view-list",
      "view-kanban",
      "view-calendar",
      "view-grid",
      "feed",
      "inbox",
      "quick-access",
      "calendar",
      "proposals-list",
    ]) {
      expect(curated.map((d) => d.key)).toContain(key);
    }
    for (const def of curated) {
      const fields = new Set(def.configSchema.map((f) => f.key));
      for (const key of requiredConfigFor(def)) {
        expect(fields, `${def.key}.requiredConfig names "${key}"`).toContain(
          key
        );
      }
    }
  });

  it("the app-surface widgets are bento only, never in a document (generation contract rule 12)", () => {
    for (const key of [
      "greeting",
      "home-tabs",
      "workspace-info",
      "quick-access",
      "ai-chat",
    ]) {
      const def = WIDGET_BY_KEY[key];
      expect(def, key).toBeDefined();
      expect(isDocumentEmbeddable(def!), key).toBe(false);
      expect(placementsFor(def!), key).toEqual(["bento"]);
    }
  });

  it("every chart is AI-placeable and document-embeddable", () => {
    const charts = WIDGET_DEFINITIONS.filter((d) => d.key.startsWith("chart-"));
    expect(charts.length).toBe(14);
    for (const c of charts) {
      expect(isAiPlaceable(c)).toBe(true);
      expect(isDocumentEmbeddable(c)).toBe(true);
    }
  });

  it("requiredConfig: explicit wins; otherwise the schema's required fields", () => {
    expect(requiredConfigFor(WIDGET_BY_KEY["view"]!)).toEqual(["viewId"]);
    expect(requiredConfigFor(WIDGET_BY_KEY["ai-doc-proposal"]!)).toEqual([
      "title",
    ]);
    expect(
      missingRequiredConfig(WIDGET_BY_KEY["view-table"]!, { profileSlug: "x" })
    ).toEqual(["viewId"]);
    expect(
      missingRequiredConfig(WIDGET_BY_KEY["view-table"]!, { viewId: "v" })
    ).toEqual([]);
    expect(
      missingRequiredConfig(WIDGET_BY_KEY["stat-card"]!, { profileSlug: "" })
    ).toEqual(["profileSlug"]);
  });
});

describe("fallback templates", () => {
  it("fills name and props, trims orphaned separators, never returns blank", () => {
    expect(
      renderRenderableFallback("{name}: {props.label}", {
        name: "Bar Chart",
        props: { label: "Backlog" },
      })
    ).toBe("Bar Chart: Backlog");
    expect(
      renderRenderableFallback("{name}: {props.label}", { name: "Bar Chart" })
    ).toBe("Bar Chart");
    expect(
      renderRenderableFallback("{props.missing}", { name: "Bar Chart" })
    ).toBe("Bar Chart");
    expect(
      renderRenderableFallback("{props.n} open", { name: "X", props: { n: 3 } })
    ).toBe("3 open");
    expect(
      renderRenderableFallback("{props.obj}", {
        name: "X",
        props: { obj: { a: 1 } },
      })
    ).toBe("X");
  });

  it("every catalog entry renders a non-empty fallback", () => {
    for (const def of WIDGET_DEFINITIONS)
      expect(fallbackFor(def).length).toBeGreaterThan(0);
  });
});

describe("example embed props (document grammar, plan §3)", () => {
  it("are the required keys as placeholders, plus a label when the cell takes one", () => {
    expect(exampleEmbedProps(WIDGET_BY_KEY["chart-live-line"]!)).toEqual({
      profileSlug: "<profileSlug>",
      label: "<label>",
    });
  });

  it("are plain data for every catalog widget (the directive is serializeEmbed's)", () => {
    for (const def of WIDGET_DEFINITIONS) {
      const props = exampleEmbedProps(def);
      expect(JSON.parse(JSON.stringify(props)), def.key).toEqual(props);
    }
  });
});

describe("configFieldsToJsonSchema", () => {
  it("emits only valid JSON Schema types for every catalog field", () => {
    const valid = new Set([
      "string",
      "number",
      "integer",
      "boolean",
      "object",
      "array",
    ]);
    let seen = 0;
    for (const def of WIDGET_DEFINITIONS) {
      const schema = configFieldsToJsonSchema(
        def.configSchema,
        requiredConfigFor(def)
      );
      for (const [key, prop] of Object.entries(schema.properties)) {
        seen++;
        expect(valid, `${def.key}.${key}`).toContain(prop.type);
      }
    }
    expect(seen).toBeGreaterThan(200);
  });

  it("carries the curated required list even when the schema lacks the field", () => {
    const schema = configFieldsToJsonSchema([], ["viewId"]);
    expect(schema.required).toEqual(["viewId"]);
    expect(schema.properties.viewId).toEqual({ type: "string" });
  });
});

describe("key namespaces", () => {
  it("built-in keys are reserved; installed keys are namespaced", () => {
    expect(isBuiltinRenderableKey("chart-bar")).toBe(true);
    expect(isBuiltinRenderableKey("welcome")).toBe(true);
    expect(isBuiltinRenderableKey("cell:pack:thing")).toBe(false);
    expect(isInstalledRenderableKey("cell:pack:thing")).toBe(true);
    expect(isInstalledRenderableKey("generated:board")).toBe(true);
    expect(isInstalledRenderableKey("chart-bar")).toBe(false);
  });
});

/**
 * Files outside this folder the leaf may read: each holds pure tables and
 * imports nothing but another file on this list (checked below), so the leaf
 * stays dependency-free transitively. The lens tables are here so the
 * work-state widgets DERIVE their section enum, caps and empty answers; the
 * frame's scanner and host rule so the cell check refuses what the frame blocks.
 */
const LEAF_OUTSIDE_FILES: Readonly<Record<string, string>> = {
  "../lens/sections.js": "../lens/sections.ts",
  "../vocabulary/goal-fields.js": "../vocabulary/goal-fields.ts",
  // The one scanner and the one host rule of the frame, which the cell
  // define-time check reads instead of its own regexes (cell-source-checks).
  "../cell-bridge/network-loads.js": "../cell-bridge/network-loads.ts",
  "../cell-bridge/external-origins.js": "../cell-bridge/external-origins.ts",
  // The token names a frame receives, which the cell define-time check reads
  // to warn on a name no host declares (cell-source-checks, unknown_token).
  "../cell-bridge/frame-token-names.js": "../cell-bridge/frame-token-names.ts",
  // The frame's size cap, which the renderer-bundle check applies to cells.
  "../cell-bridge/frame-size.js": "../cell-bridge/frame-size.ts",
  // The live room's op name, which a bundle cell declaring it must pair with
  // its editor schema (renderer-bundle check).
  "../cell-bridge/live-room.js": "../cell-bridge/live-room.ts",
  // The inputs a cell may declare and their one parser (frame contract v9),
  // which the renderer-bundle check applies to a cell's `inputs`.
  "../cell-bridge/proposed-input.js": "../cell-bridge/proposed-input.ts",
  // The presentations a cell may declare and their one parser, which the
  // renderer-bundle check applies to a cell's `presentation`.
  "../cell-bridge/cell-presentation.js": "../cell-bridge/cell-presentation.ts",
  // The subject and installed-cell shapes the content types and the local
  // pack contract read (content-types.ts, local-pack.ts) and the cell refs
  // the pack walk answers (renderer-packs.ts); all type-only. The resolution
  // imports only RESOLUTION_MAY_IMPORT below.
  "../renderer-resolution/index.js": "../renderer-resolution/index.ts",
};

/**
 * The ONE exception to "an outside file imports only other outside files":
 * the resolution re-exports the pack walk and the content types (decision
 * d69849d3, rules `renderer-work`: one door for every host), so it may import
 * exactly these two renderables modules, which the leaf rule above already
 * holds (each imports only this folder and LEAF_OUTSIDE_FILES). Pinned as a
 * set: a third import, or one of these dropped, fails.
 */
const RESOLUTION_FILE = "../renderer-resolution/index.ts";
const RESOLUTION_MAY_IMPORT = [
  "../renderables/content-types.js",
  "../renderables/renderer-packs.js",
] as const;
const IMPORT_FROM = /^\s*(?:import|export)[^;]*?from\s+"([^"]+)"/gm;

describe("leaf subpath", () => {
  it("imports nothing but its own relative files (no zod, drizzle, react)", () => {
    const dir = import.meta.dirname;
    const files = readdirSync(dir).filter(
      (f) => f.endsWith(".ts") && !f.endsWith(".test.ts")
    );
    expect(files.length).toBeGreaterThanOrEqual(6);
    let imports = 0;
    for (const f of files) {
      const src = readFileSync(join(dir, f), "utf8");
      for (const m of src.matchAll(IMPORT_FROM)) {
        imports++;
        if (Object.hasOwn(LEAF_OUTSIDE_FILES, m[1]!)) continue;
        expect(m[1], `${f} imports ${m[1]}`).toMatch(/^\.\//);
      }
    }
    expect(imports).toBeGreaterThan(5);
  });

  it("the files it reads outside its folder import only each other", () => {
    const dir = import.meta.dirname;
    for (const file of Object.values(LEAF_OUTSIDE_FILES)) {
      if (file === RESOLUTION_FILE) continue; // pinned in its own test below
      const src = readFileSync(join(dir, file), "utf8");
      for (const m of src.matchAll(IMPORT_FROM)) {
        const target = posix.relative(
          dir,
          posix.resolve(dir, posix.dirname(file), m[1]!)
        );
        expect(
          Object.hasOwn(LEAF_OUTSIDE_FILES, target),
          `${file} imports ${m[1]} (${target})`
        ).toBe(true);
      }
    }
  });

  it("the resolution imports exactly the two pure renderables modules", () => {
    const src = readFileSync(
      join(import.meta.dirname, RESOLUTION_FILE),
      "utf8"
    );
    const imported = [
      ...new Set([...src.matchAll(IMPORT_FROM)].map((m) => m[1]!)),
    ].sort();
    expect(imported).toEqual([...RESOLUTION_MAY_IMPORT]);
    // The regex sees both an `import` and an `export … from` line.
    expect(
      new RegExp(IMPORT_FROM.source, "m").test('export { a } from "x";')
    ).toBe(true);
  });

  it("keeps the content-kind taxonomy", () => {
    expect([...CONTENT_KINDS]).toContain("widget");
  });
});

describe("composite create_view types", () => {
  it("every type a create_view op may ask for is a structured view or a playbook UI view", async () => {
    const { COMPOSITE_VIEW_TYPES, STRUCTURED_VIEW_TYPES, VIEW_BY_KEY } =
      await import("./views.js");
    for (const t of COMPOSITE_VIEW_TYPES) {
      if (t === "pipeline" || t === "bento") {
        expect(VIEW_BY_KEY[t]?.implemented, t).toBe(true);
        continue;
      }
      expect(STRUCTURED_VIEW_TYPES, t).toContain(t);
    }
  });

  it("a plan may file a graph and a timeline, as synap_create_view can", async () => {
    const { COMPOSITE_VIEW_TYPES, AGENT_CREATABLE_VIEW_DEFINITIONS } =
      await import("./views.js");
    const creatable = AGENT_CREATABLE_VIEW_DEFINITIONS.map((d) => d.key);
    for (const t of ["graph", "timeline"] as const) {
      expect(creatable, t).toContain(t);
      expect(COMPOSITE_VIEW_TYPES, t).toContain(t);
    }
  });

  it("is the same list @synap-core/types/proposals exports", async () => {
    const views = await import("./views.js");
    const proposals = await import("../proposals/index.js");
    expect(proposals.COMPOSITE_VIEW_TYPES).toBe(views.COMPOSITE_VIEW_TYPES);
  });
});

describe("work-state widgets (generative documents, contract 1)", () => {
  const WORK_STATE = ["lens-section", "work-release", "status-mark"] as const;
  const MADE_PLACEABLE = [
    "active-sessions",
    "agent-runs",
    "agent-spend",
    "session-goal-bar",
  ] as const;

  it("each is a catalog widget an agent may place in a document", () => {
    for (const key of [...WORK_STATE, ...MADE_PLACEABLE]) {
      const def = WIDGET_BY_KEY[key];
      expect(def, key).toBeDefined();
      expect(isAiPlaceable(def!), key).toBe(true);
      expect(isDocumentEmbeddable(def!), key).toBe(true);
      expect(def!.aiHint, key).toBeTruthy();
    }
  });

  it("declares exactly the config each one cannot render without", () => {
    expect(requiredConfigFor(WIDGET_BY_KEY["lens-section"]!)).toEqual([
      "section",
    ]);
    expect(requiredConfigFor(WIDGET_BY_KEY["status-mark"]!)).toEqual(["id"]);
    expect(requiredConfigFor(WIDGET_BY_KEY["work-release"]!)).toEqual([]);
    expect(requiredConfigFor(WIDGET_BY_KEY["session-goal-bar"]!)).toEqual([
      "sessionId",
    ]);
    for (const key of ["active-sessions", "agent-runs", "agent-spend"])
      expect(requiredConfigFor(WIDGET_BY_KEY[key]!), key).toEqual([]);
  });

  it("lens-section's section is the five attention classes, derived, never hand-listed", () => {
    const schema = configFieldsToJsonSchema(
      WIDGET_BY_KEY["lens-section"]!.configSchema,
      requiredConfigFor(WIDGET_BY_KEY["lens-section"]!)
    );
    expect(schema.properties.section!.enum).toEqual([...ATTENTION_CLASSES]);
    // The page's other sections come from other reads: never placeable here.
    const others = LENS_SECTION_ORDER.filter(
      (s) => !(ATTENTION_CLASSES as readonly string[]).includes(s)
    );
    expect(others).toEqual(["doneWhen", "participants", "structure", "data"]);
    for (const s of others)
      expect(schema.properties.section!.enum, s).not.toContain(s);
    // A block has no action to offer, so INVITE is never one of its answers.
    expect(schema.properties.empty!.enum).toEqual([
      ...LENS_SECTION_EMPTY_ANSWERS,
    ]);
    expect(schema.properties.empty!.enum).not.toContain("invite");
    expect(schema.properties.limit).toMatchObject({
      type: "integer",
      minimum: 1,
      maximum: 10,
    });
    expect(schema.required).toEqual(["section"]);
  });

  it("none takes a scope: the host stamps it from the document", () => {
    for (const key of WORK_STATE) {
      const keys = WIDGET_BY_KEY[key]!.configSchema.map((f) => f.key);
      for (const scope of ["scope", "workspaceId", "projectId", "trackId"])
        expect(keys, key).not.toContain(scope);
    }
  });

  it("a document embed of each is drawn as a built-in cell", () => {
    for (const key of WORK_STATE) {
      expect(
        describeEmbed({ kind: "cell", attrs: { cellKey: key } }),
        key
      ).toEqual({
        kind: "cell-builtin",
        cellKey: key,
        label: WIDGET_BY_KEY[key]!.name,
      });
    }
  });
});
