/**
 * TRIPWIRE: the columns a copy of a view may hold are the columns the app shows.
 *
 * A view is sent out of the pod by the pod (`services/sharing/view-freeze.ts`),
 * which picks its columns with `@synap-core/types/views` (`shown-columns.ts`).
 * The app draws the same view with its own code (app-bases,
 * `packages/web/src/view-renderer`). If the two part, a column the sharer has
 * hidden could leave the pod. Until the app imports the shared rule, this feeds
 * BOTH the same stored views, every spelling a config was ever saved in, and
 * fails when one answers differently.
 *
 * The app's REAL code runs: `readTableViewConfig.ts` and `entityToItem.ts` have
 * type-only imports and are imported as they are; `effectiveTableColumns.ts`
 * also holds React hooks, so it is transpiled and given stand-ins for its
 * imports: only its pure `resolveTableViewColumns` is called.
 *
 * NOT covered: what a list row shows when neither the view nor its kind chooses
 * fields. The app's card picks some; the copy then holds the name only, so it
 * can only send less. The labels are not compared either.
 *
 * Needs the sibling checkout `../synap-app` (CI, the devbox and the Mac lay the
 * repos out side by side); without it the test FAILS, never skips.
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { beforeAll, describe, expect, it } from "vitest";
import {
  listColumnKeys,
  listFieldChoice,
  readTableColumnsConfig,
  tableColumnKeys,
} from "@synap-core/types/views";
import { PRESENTATION_FIELD_CAPS } from "@synap-core/types/presentation";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "../../../..");
const APP = join(REPO, "../synap-app/packages/web/src/view-renderer");
const CONFIG = join(APP, "shared/readTableViewConfig.ts");
const COLUMNS = join(APP, "shared/effectiveTableColumns.ts");
const ITEMS = join(APP, "utils/entityToItem.ts");
const MOVED =
  "is missing: the app moved or renamed it. Point this test at it, or drop the test once the app imports @synap-core/types/views.";

type AppConfig = {
  columns: string[] | null;
  hidden: string[];
  order: string[] | null;
  sort: unknown;
};
let readApp: (config: unknown) => AppConfig;
let resolveApp: (
  config: AppConfig,
  properties: Array<{ slug: string }>
) => Array<{ id: string }>;
let knobsApp: (config: unknown) => { fields: string[] | null };

const DECLARED = ["stage", "budget", "due", "salary"];

/** Every shape a table's columns and sort were saved in, and odd ones. */
const TABLES: Array<[string, unknown]> = [
  ["nothing saved", {}],
  ["no config", null],
  ["named", { visibleColumns: ["budget", "stage"] }],
  ["named with a path", { visibleColumns: ["properties.budget"] }],
  ["the title named last", { visibleColumns: ["budget", "title"] }],
  ["named twice", { visibleColumns: ["budget", "budget"] }],
  [
    "named, then hidden",
    { visibleColumns: ["budget", "salary"], hiddenColumns: ["salary"] },
  ],
  ["hidden only", { hiddenColumns: ["properties.salary"] }],
  ["the title hidden", { hiddenColumns: ["title"] }],
  ["ordered", { columnOrder: ["due", "ghost", "stage"] }],
  ["ordered and hidden", { columnOrder: ["due"], hiddenColumns: ["due"] }],
  ["nobody declares it", { visibleColumns: ["ghost", "createdAt"] }],
  ["empty lists", { visibleColumns: [], hiddenColumns: [], columnOrder: [] }],
  ["not lists", { visibleColumns: "budget", hiddenColumns: 3 }],
  ["odd items", { visibleColumns: ["budget", null, "", 4, "  "] }],
  ["older: slugs", { columns: ["stage", "budget"] }],
  [
    "older: rows, one hidden",
    {
      columns: [
        { id: "stage", field: "properties.stage" },
        { id: "salary", field: "salary", visible: false },
        { id: "budget", order: -1 },
      ],
    },
  ],
  ["older: every row hidden", { columns: [{ id: "salary", visible: false }] }],
  ["older: odd rows", { columns: [null, {}, { id: "" }, "budget"] }],
  [
    "today's keys beat the older ones",
    { visibleColumns: ["stage"], columns: ["salary"] },
  ],
  [
    "sorted",
    { defaultSort: { field: "properties.budget", direction: "desc" } },
  ],
  ["older sort", { sortColumn: "budget", sortDirection: "DESC" }],
  ["older sort list", { sort: [{ property: "due", direction: "asc" }] }],
  ["older sortBy", { sortBy: [{ field: "due", order: "desc" }] }],
  [
    "two sorts",
    {
      defaultSort: { field: "budget" },
      sortColumn: "due",
      sortDirection: "desc",
    },
  ],
  ["a sort that names nothing", { defaultSort: { direction: "desc" } }],
];
const LISTS: Array<[string, unknown]> = [
  ["nothing saved", {}],
  ["chosen", { cardFields: ["properties.stage", "budget"] }],
  ["chosen as a table's", { visibleColumns: ["budget"] }],
  ["both", { cardFields: ["stage"], visibleColumns: ["salary"] }],
  ["an empty choice", { cardFields: [], visibleColumns: ["budget"] }],
  ["hidden is a table's key", { hiddenColumns: ["stage"] }],
];

beforeAll(async () => {
  for (const file of [CONFIG, COLUMNS, ITEMS])
    expect(existsSync(file), `${file} ${MOVED}`).toBe(true);
  readApp = (await import(CONFIG)).readTableViewConfig;
  knobsApp = (await import(ITEMS)).viewKnobsOf;

  const { outputText } = ts.transpileModule(readFileSync(COLUMNS, "utf8"), {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
    },
  });
  const module = { exports: {} as Record<string, unknown> };
  const standIns = {
    TITLE_COLUMN: { id: "title", minWidth: 0 },
    propertyToTableColumn: (p: { slug: string }) => ({
      id: p.slug,
      minWidth: 0,
    }),
    resolvePropertyLabel: (p: { slug: string }) => p.slug,
    readTableViewConfig: readApp,
  };
  new Function("module", "exports", "require", outputText)(
    module,
    module.exports,
    () => standIns
  );
  resolveApp = module.exports.resolveTableViewColumns as typeof resolveApp;
  expect(resolveApp, `resolveTableViewColumns ${MOVED}`).toBeTypeOf("function");
}, 30_000);

describe("the pod sends the columns the app shows", () => {
  it.each(TABLES)("a table: %s", (_name, config) => {
    const app = readApp(config);
    const shared = readTableColumnsConfig(config);
    expect(tableColumnKeys(shared, DECLARED)).toEqual(
      resolveApp(
        app,
        DECLARED.map((slug) => ({ slug }))
      ).map((c) => c.id)
    );
    expect(shared.sort).toEqual(app.sort);
  });

  it.each(LISTS)("a list: %s", (_name, config) => {
    const app = knobsApp(config).fields;
    const shared = listFieldChoice(config);
    expect(shared).toEqual(app);
    // `useEntityViewKinds` keeps this many for a row, after the name.
    if (shared) {
      expect(listColumnKeys(shared).length).toBeLessThanOrEqual(
        1 + PRESENTATION_FIELD_CAPS.row
      );
    }
  });

  it("the views fed here do differ (non-vacuity)", () => {
    const answers = new Set(
      TABLES.map(([, config]) =>
        tableColumnKeys(readTableColumnsConfig(config), DECLARED).join()
      )
    );
    expect(answers.size).toBeGreaterThan(8);
    expect([...answers].some((a) => !a.includes("salary"))).toBe(true);
  });
});
