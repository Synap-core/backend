import { describe, expect, it } from "vitest";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { TYPE_SCALE, typeClassFor } from "../lib/type-scale";
import {
  countByFolder,
  filesWithHandSetSizes,
  folderOf,
  handSetSizes,
} from "./type-scale-count";

/**
 * Hand-set text size RATCHET: per folder, can only go down.
 *
 * Text sizes are named (`type-meta`, `type-caption`, …: `lib/type-scale.ts`).
 * A new `text-[13px]` fails here. A folder under its ceiling passes, so a branch
 * that removes sizes never has to touch the baseline. Lock a reduction in with
 *   UPDATE_RATCHET=1 node_modules/.bin/vitest run __tripwires__/type-scale-ratchet.test.ts
 * (the update only LOWERS a ceiling).
 */

const APP_ROOT = join(fileURLToPath(new URL(".", import.meta.url)), "..");
const BASELINE_PATH = join(APP_ROOT, "__tripwires__/type-scale-baseline.json");

describe("type scale", () => {
  it("every named size reads a token the console declares", () => {
    const css = readFileSync(join(APP_ROOT, "app/synap-tokens.css"), "utf8");
    for (const { name, token } of TYPE_SCALE)
      expect(css, `type-${name}`).toContain(`${token}:`);
  });

  it("the Tailwind config registers them, after HeroUI's own sizes", () => {
    const config = readFileSync(join(APP_ROOT, "tailwind.config.ts"), "utf8");
    const at = config.indexOf("addUtilities(typeScaleUtilities)");
    expect(at).toBeGreaterThan(config.indexOf("heroui({"));
  });

  it("points a hand-set size at its named one", () => {
    expect([10.5, 12.5, 13.5, 14, 16, 22].map(typeClassFor)).toEqual([
      "type-label",
      "type-meta",
      "type-caption",
      "type-row-title",
      "type-heading",
      "type-title",
    ]);
  });
});

describe("hand-set text sizes cannot grow", () => {
  const files = filesWithHandSetSizes(APP_ROOT);
  const current = countByFolder(files);
  const baseline = JSON.parse(readFileSync(BASELINE_PATH, "utf8")) as Record<
    string,
    number
  >;

  it("sees every spelling, and ignores token sizes", () => {
    expect(
      handSetSizes(
        'text-[12.5px] text-[1rem] text-[length:11px] fontSize: 13 fontSize="14px" font-size:1.25rem'
      )
    ).toEqual([12.5, 16, 11, 13, 14, 20]);
    expect(
      handSetSizes(
        'text-[length:var(--synap-text-xs)] fontSize: "var(--synap-text-md)" text-[#fff] type-meta'
      )
    ).toEqual([]);
    expect(folderOf("app/(admin)/agents/_lib/row.tsx")).toBe(
      "app/(admin)/agents"
    );
  });

  it("no folder has more hand-set sizes than its baseline (a new folder's is 0)", () => {
    const problems = Object.entries(current)
      .filter(([folder, n]) => n > (baseline[folder] ?? 0))
      .map(([folder, n]) => {
        const inFolder = files
          .filter((f) => f.folder === folder)
          .map((f) => {
            const hints = [...new Set(f.sizes)]
              .map((px) => `${px}px -> ${typeClassFor(px)}`)
              .join(", ");
            return `    ${f.key} (${f.sizes.length}): ${hints}`;
          });
        return `  ${folder}: ${baseline[folder] ?? 0} -> ${n}\n${inFolder.join("\n")}`;
      });
    expect(
      problems,
      "\nHand-set text sizes grew:\n" +
        problems.join("\n") +
        "\nUse the named size instead of the literal (e.g. `type-meta` for text-[12px]); " +
        "the list is in lib/type-scale.ts. Do not raise the baseline.\n"
    ).toEqual([]);
  });

  if (process.env.UPDATE_RATCHET === "1") {
    it("UPDATE_RATCHET=1 lowers the baseline (never raises it)", () => {
      const next = Object.fromEntries(
        Object.entries(baseline)
          .map(([f, max]) => [f, Math.min(max, current[f] ?? 0)] as const)
          .filter(([, n]) => n > 0)
      );
      writeFileSync(BASELINE_PATH, JSON.stringify(next, null, 2) + "\n");
    });
  }
});
