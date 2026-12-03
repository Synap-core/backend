import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { stripComments } from "../../../../scripts/strip-comments.mjs";
import {
  FENCED_CLASS_MODES,
  FENCED_FLOW_TYPES,
} from "../services/diagnose/fenced-modes.js";

/**
 * TRIPWIRE: every diagnose mode has a decision for a key the grant fences.
 *
 * `services/diagnose/fenced-modes.ts` is the ONE table of which modes a fenced
 * key may use. A class (`DiagnoseClass`, `CLASS_VALUES`) or a flow type
 * (`FlowType`) added without a row there would answer a fenced key by the
 * person's floor or be refused with no reason. Source scan of the three
 * unions: it proves the table keys equal them, and that the two doors reach
 * the diagnose service only through `diagnoseRouter` (one derivation of the
 * fence). It does not prove an `allowed` mode reads through the grant: that is
 * `fenced-modes.pglite.test.ts`.
 */
const HERE = dirname(fileURLToPath(import.meta.url));
const read = (rel: string) => readFileSync(join(HERE, rel), "utf8");

function unionMembers(src: string, name: string): string[] {
  const start = src.indexOf(`export type ${name} =`);
  expect(start, `${name} is declared`).toBeGreaterThan(-1);
  const end = src.indexOf(";", start);
  const body = src
    .slice(start, end)
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/\/\/.*$/gm, "");
  return [...body.matchAll(/"([a-z_]+)"/g)].map((m) => m[1]!).sort();
}

describe("diagnose fenced modes", () => {
  it("every DiagnoseClass has a row", () => {
    const classes = unionMembers(
      read("../services/diagnose/types.ts"),
      "DiagnoseClass"
    );
    expect(classes.length).toBeGreaterThan(5);
    expect(Object.keys(FENCED_CLASS_MODES).sort()).toEqual(classes);
  });
  it("CLASS_VALUES (the accepted types) equals the table", () => {
    const src = read("../services/diagnose/index.ts");
    const m = src.match(
      /const CLASS_VALUES: DiagnoseClass\[\] = \[([\s\S]*?)\];/
    );
    expect(m).not.toBeNull();
    const values = [...m![1]!.matchAll(/"([a-z_]+)"/g)]
      .map((x) => x[1]!)
      .sort();
    expect(Object.keys(FENCED_CLASS_MODES).sort()).toEqual(values);
  });
  it("every FlowType has a row", () => {
    const flows = unionMembers(read("../services/runs/types.ts"), "FlowType");
    expect(flows.length).toBeGreaterThan(5);
    expect(Object.keys(FENCED_FLOW_TYPES).sort()).toEqual(flows);
  });
  it("an allowed mode that reads rows names the grant subject it needs", () => {
    for (const [k, m] of [
      ...Object.entries(FENCED_CLASS_MODES),
      ...Object.entries(FENCED_FLOW_TYPES),
    ])
      if (m.allowed && k !== "entity")
        expect(m.subject, k).toEqual(expect.any(String));
  });
  it("both doors call only diagnoseRouter of the diagnose service", () => {
    const rest = stripComments(
      read("../routers/hub-protocol/rest/diagnose.ts"),
      "ts"
    );
    const mcp = stripComments(read("../routers/mcp/handlers/read.ts"), "ts");
    const importsOf = (src: string) =>
      [...src.matchAll(/services\/diagnose\/([\w./-]+)/g)].map((m) => m[1]);
    expect(importsOf(rest)).toEqual(["index.js"]);
    expect(importsOf(mcp)).toEqual(["index.js"]);
    expect(rest).toMatch(
      /import \{ diagnoseRouter \} from "[^"]*services\/diagnose\/index\.js"/
    );
    expect(mcp).toMatch(
      /const \{ diagnoseRouter \} =\s*await import\("[^"]*services\/diagnose\/index\.js"\)/
    );
  });
});
