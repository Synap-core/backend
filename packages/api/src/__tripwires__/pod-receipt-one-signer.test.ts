/**
 * TRIPWIRE: one file signs a receipt, `services/proofs/check-fact-online.ts`.
 *
 * A receipt says "this pod asked the source and was told this". It is true
 * only because its one caller wrote every claim from the source's answer. A
 * second caller could sign what a person or an agent supplied, and the door
 * (`verifyProof`) would answer "valid" for it.
 *
 * DERIVED: every source file under `packages/` and `apps/` (tests, declarations
 * and build output skipped), comments stripped, that names `signPodReceipt` in
 * any way: an import, an alias, a re-export, a namespace or string access.
 *
 * DOES NOT SEE: a name built from pieces; code that signs with the pod's key
 * without this function.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { stripComments } from "../../../../scripts/strip-comments.mjs";

const REPO = fileURLToPath(new URL("../../../../", import.meta.url));

/** Where it is defined, and the module @synap/api reads it through. */
const HOMES = [
  "packages/api/src/utils/pod-identity.ts",
  "packages/database/src/utils/pod-identity.ts",
];
const SIGNER = "packages/api/src/services/proofs/check-fact-online.ts";

const SKIP_DIRS = new Set([
  "node_modules",
  "dist",
  "build",
  "coverage",
  ".next",
  ".turbo",
  "__tests__",
  "__tripwires__",
]);
const SOURCE = /\.[cm]?[jt]sx?$/;
const NOT_SOURCE = /\.(?:test|spec)\.[cm]?[jt]sx?$|\.d\.[cm]?ts$/;

function walk(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const { name } = entry;
    if (entry.isDirectory()) {
      return SKIP_DIRS.has(name) ? [] : walk(join(dir, name));
    }
    const isSource =
      entry.isFile() && SOURCE.test(name) && !NOT_SOURCE.test(name);
    return isSource ? [join(dir, name)] : [];
  });
}

const NAME = /\bsignPodReceipt\b/;

/** The files whose code names the signing function. */
function naming(files: Array<{ file: string; source: string }>): string[] {
  return files
    .filter(({ source }) => NAME.test(source))
    .filter(({ source }) => NAME.test(stripComments(source, "ts")))
    .map(({ file }) => file)
    .sort();
}

/** The same, without its two homes. */
const signers = (files: Array<{ file: string; source: string }>) =>
  naming(files).filter((file) => !HOMES.includes(file));

describe("one file signs a receipt", () => {
  const files = ["packages", "apps"]
    .flatMap((top) => walk(join(REPO, top)))
    .map((path) => ({
      file: relative(REPO, path).split(sep).join("/"),
      source: readFileSync(path, "utf8"),
    }));

  it("the scan reaches both trees, the two homes and the signer", () => {
    const inApps = files.filter(({ file }) => file.startsWith("apps/api/src/"));
    expect(files.length).toBeGreaterThan(1000);
    expect(inApps.length).toBeGreaterThan(0);
    expect(naming(files)).toEqual(expect.arrayContaining([...HOMES, SIGNER]));
  });

  it.each([
    ["an import", 'import { signPodReceipt } from "@synap/database";'],
    ["an alias", 'import { signPodReceipt as s } from "@synap/database";'],
    ["a re-export", 'export { signPodReceipt } from "./pod-identity.js";'],
    ["a namespace", "database.signPodReceipt(claims);"],
    ["a string access", 'database["signPodReceipt"](claims);'],
  ])("a second one is caught: %s", (_name, source) => {
    const file = "apps/api/src/second.ts";
    expect(signers([...files, { file, source }])).toEqual([file, SIGNER]);
  });

  it("a comment that names it is not one", () => {
    const source = "// see signPodReceipt\n/* signPodReceipt */ export {};";
    expect(signers([{ file: "apps/api/src/prose.ts", source }])).toEqual([]);
  });

  it("only checkFactOnline does", () => {
    // Another file here: do not add it, give `checkFactOnline` a source.
    expect(signers(files)).toEqual([SIGNER]);
  });
});
