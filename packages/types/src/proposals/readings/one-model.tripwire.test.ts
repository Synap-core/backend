import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { stripComments } from "../../../../../scripts/strip-comments.mjs";

/**
 * TRIPWIRE: the proposed layer's models live ONCE, here (wave 7 slice 6a).
 *
 * Pod admin built them locally slice by slice (the object layer, the
 * document frame, the session and process layers, the stopped graph and its
 * fixes, the Always sheet), and the desktop then copied two of them field for
 * field. They now live in `@synap-core/types/proposals/readings` (and the
 * session rows they read, `units/session-rows.ts`), so pod admin, the desktop
 * and the phone read one model. This holds pod admin to it: no file of the
 * app DECLARES a function or constant under the name of one this folder
 * exports. Reading it, re-exporting it or binding it under another name
 * (pod admin's `objectLayerOf` hands its value reader to `readObjectLayer`)
 * is fine; a second implementation is not. The desktop and the phone are held
 * by their own repos once they switch (a sibling checkout is not in this
 * repo's CI). It lives beside the models, not in pod admin's `__tripwires__`,
 * so the types suite every model change runs runs it (the processes
 * precedent, `processes/pod-admin-one-rule.tripwire.test.ts`).
 *
 * DERIVED, never a hand list: the names are the runtime exports of every
 * module of this folder (imported, so a type is never counted), plus the
 * session rows; the scanned set is every .ts/.tsx of pod admin but tests and
 * build output. A new model joins by being exported; a new page is scanned by
 * existing. Comments are stripped first, so a note naming a model is not a
 * declaration.
 *
 * WHAT IT DOES NOT SEE: a copy under another name (a re-implemented
 * `stoppedGraphReport` called `partialRunReport`), a copy written as a class
 * method or an object property, and copies in the desktop or the phone.
 * Granularity is the declaration's name.
 */

const HERE = fileURLToPath(new URL(".", import.meta.url));
const APP_ROOT = join(HERE, "../../../../../apps/pod-admin");
/** The one sibling module the session layer reads, moved in the same slice. */
const SIBLINGS = [join(HERE, "../../units/session-rows.ts")];

/** Every module of this folder (its index last), plus the sibling. */
const modelFiles = [
  ...readdirSync(HERE)
    .filter((f) => /\.ts$/.test(f) && !/\.test\.ts$/.test(f))
    .sort((a, b) => Number(a === "index.ts") - Number(b === "index.ts"))
    .map((f) => join(HERE, f)),
  ...SIBLINGS,
];

/** Each runtime export (a function or a constant, never a type) → the module that owns it. */
async function modelExports(): Promise<Map<string, string>> {
  const owner = new Map<string, string>();
  for (const file of modelFiles) {
    const mod = (await import(file)) as Record<string, unknown>;
    for (const name of Object.keys(mod)) {
      if (!owner.has(name)) owner.set(name, relative(HERE, file));
    }
  }
  return owner;
}

const SKIP_DIRS = new Set([
  "node_modules",
  ".next",
  "__tripwires__",
  ".turbo",
  "coverage",
]);

function sourceFiles(dir = APP_ROOT): string[] {
  return readdirSync(dir).flatMap((entry) => {
    if (SKIP_DIRS.has(entry)) return [];
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) return sourceFiles(full);
    return /\.(ts|tsx)$/.test(entry) && !/\.test\.tsx?$/.test(entry)
      ? [full]
      : [];
  });
}

const FILES = sourceFiles().map((f) => ({
  path: relative(APP_ROOT, f),
  src: stripComments(readFileSync(f, "utf8"), "ts") as string,
}));

/** A declaration of `name`: `function name`, `const name =`, `let name:`… */
function declares(src: string, name: string): boolean {
  return new RegExp(
    `(?:\\bfunction\\s*\\*?\\s+${name}\\b|\\b(?:const|let|var)\\s+${name}\\s*[=:])`
  ).test(src);
}

describe("the proposed layer's models live once, in @synap-core/types", () => {
  it("can see what it hunts (non-vacuity)", async () => {
    const NAMES = [...(await modelExports()).keys()];
    // The folder's models, the moved ones among them.
    expect(NAMES.length).toBeGreaterThan(40);
    for (const moved of [
      "readObjectLayer",
      "stoppedGraphReport",
      "readMemberFixes",
      "saveAlways",
      "sessionLayer",
      "stageLayer",
      "deliverableRows",
    ]) {
      expect(NAMES).toContain(moved);
    }
    // A whole app, not an empty glob.
    expect(FILES.length).toBeGreaterThan(300);
    // Pod admin reaches the shared models.
    expect(
      FILES.filter((f) =>
        /from\s+["']@synap-core\/types\/proposals\/readings["']/.test(f.src)
      ).length
    ).toBeGreaterThan(10);
    // The declaration matcher still matches every form it claims to.
    expect(
      declares(
        "export function stoppedGraphReport(input) {",
        "stoppedGraphReport"
      )
    ).toBe(true);
    expect(declares("const saveAlways = async () => {}", "saveAlways")).toBe(
      true
    );
    expect(
      declares(
        "export const RECORD_FIELDS_SHOWN: number = 9;",
        "RECORD_FIELDS_SHOWN"
      )
    ).toBe(true);
    expect(declares("async function sessionLayer(", "sessionLayer")).toBe(true);
    // …and never a read, a re-export or a longer name.
    expect(declares("const v = sessionLayer(view, s);", "sessionLayer")).toBe(
      false
    );
    expect(declares("export { sessionLayer } from 'x';", "sessionLayer")).toBe(
      false
    );
    expect(declares("function sessionLayerRows(", "sessionLayer")).toBe(false);
  });

  it("no file of pod admin declares a second one", async () => {
    const OWNER = await modelExports();
    const NAMES = [...OWNER.keys()];
    const copies = FILES.flatMap((f) =>
      NAMES.filter((name) => declares(f.src, name)).map(
        (name) => `${f.path}: ${name} (one model: ${OWNER.get(name)})`
      )
    );
    expect(copies).toEqual([]);
  });
});
