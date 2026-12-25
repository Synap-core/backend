/**
 * EVERY read of a template catalog declares this pod's level
 * (`@synap-core/core/template-level`). A read that forgets it is served as if
 * the pod were older: it would list one version and install another.
 *
 * Scans every fetch of `/api/packages` or `/api/marketplace` in the pod's
 * code; `cp-catalog-sync`'s own sends are checked by its behaviour below.
 */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import {
  TEMPLATE_LEVEL,
  TEMPLATE_LEVEL_HEADERS,
} from "@synap-core/core/template-level";
import { describe, expect, it } from "vitest";

const ROOT = resolve(import.meta.dirname, "../../../..");
const URL_IN_CODE = /\$\{\w+\}\/api\/(packages|marketplace)\b/;
/** The one local GET helper: its body is checked instead of its callers. */
const HELPER = "safeFetchJson(";

/** The catalog reads of `source` that do not send the header, as line numbers. */
function silentReads(source: string): { reads: number; silent: number[] } {
  const lines = source.split("\n");
  const silent: number[] = [];
  let reads = 0;
  lines.forEach((line, i) => {
    if (/^\s*(\*|\/\/|\/\*)/.test(line) || !URL_IN_CODE.test(line)) return;
    reads += 1;
    const before = lines.slice(Math.max(0, i - 2), i + 1).join("\n");
    if (before.includes(HELPER)) return;
    if (
      !lines
        .slice(i, i + 12)
        .join("\n")
        .includes("TEMPLATE_LEVEL_HEADERS")
    ) {
      silent.push(i + 1);
    }
  });
  const helper = source.indexOf(`async function ${HELPER}`);
  if (
    helper >= 0 &&
    !source.slice(helper, helper + 300).includes("TEMPLATE_LEVEL_HEADERS")
  ) {
    silent.push(source.slice(0, helper).split("\n").length);
  }
  return { reads, silent };
}

describe("every catalog read declares this pod's template level", () => {
  const files = execFileSync("git", ["ls-files", "packages", "apps"], {
    cwd: ROOT,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  })
    .split("\n")
    .filter(
      (f) =>
        /\/src\/.*\.tsx?$/.test(f) && !/(\.test\.tsx?$|__tests__\/)/.test(f)
    );

  it("no read is silent", () => {
    let reads = 0;
    const silent: string[] = [];
    for (const file of files) {
      const found = silentReads(readFileSync(join(ROOT, file), "utf8"));
      reads += found.reads;
      silent.push(...found.silent.map((n) => `${file}:${n}`));
    }
    expect(reads).toBeGreaterThanOrEqual(14);
    expect(silent).toEqual([]);
  });

  it("the scan sees a read that forgets it", () => {
    expect(
      silentReads("await fetch(`${base}/api/packages/${slug}`);").silent
    ).toEqual([1]);
    expect(
      silentReads("async function safeFetchJson(url) {\n  fetch(url)\n}").silent
    ).toEqual([1]);
  });

  it("the health page says the same level, to the marketplace site", () => {
    expect(readFileSync(join(ROOT, "apps/api/src/index.ts"), "utf8")).toContain(
      "templateLevel: TEMPLATE_LEVEL,"
    );
  });

  it("the header carries the declared level", () => {
    expect(TEMPLATE_LEVEL_HEADERS).toEqual({
      "X-Synap-Template-Level": String(TEMPLATE_LEVEL),
    });
  });
});
