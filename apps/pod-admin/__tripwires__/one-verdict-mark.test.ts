/**
 * One approval verdict look (review fix 1, founder 14 Dec 2026). "Never" was
 * drawn three ways: a red pill, a grey dash saying "Off" and a hand-made
 * "Auto-approve / Require proposal" pill. The mark is now
 * `(admin)/components/verdict-mark.tsx` (tone, icon, word per mode); this
 * refuses a second one in any app or lib source file.
 */
import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const APP_ROOT = join(fileURLToPath(new URL(".", import.meta.url)), "..");
const THE_MARK = "app/(admin)/components/verdict-mark.tsx";

const SECOND_LOOKS: ReadonlyArray<[string, RegExp]> = [
  [
    "a mode → tone/icon table of its own",
    /\b(MODE_TONE|MODE_ICON|MATRIX_MARKS)\b/,
  ],
  [
    "another word for a verdict",
    /["'`>](Auto-approve|Require proposal|Ask first)["'`<]/,
  ],
  [
    "the browser's older rule words (`verdictLabel`)",
    /[{,]\s*verdictLabel\s*[,}]/,
  ],
  [
    "a hand-made pill saying a verdict",
    /<(StatusPill|Chip)\b[^>]*?resolve(ActionRunMode|MatrixMark)Label/,
  ],
  [
    "a hand-styled verdict",
    /verdict\s*===\s*"(auto|propose|deny)"\s*\?\s*"(bg|text|ring)-/,
  ],
];

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = join(dir, e.name);
    if (e.isDirectory()) return sources(p);
    return /\.tsx?$/.test(e.name) && !/\.test\.tsx?$/.test(e.name) ? [p] : [];
  });
}

const FILES = ["app", "lib"]
  .flatMap((d) => sources(join(APP_ROOT, d)))
  .map((p) => [relative(APP_ROOT, p), readFileSync(p, "utf8")] as const);

describe("one approval verdict mark", () => {
  it("scans the console's sources, the mark among them", () => {
    expect(FILES.length).toBeGreaterThan(200);
    expect(FILES.map(([f]) => f)).toContain(THE_MARK);
  });

  it.each(SECOND_LOOKS)("has no %s", (_what, pattern) => {
    const found = FILES.filter(
      ([file, source]) => file !== THE_MARK && pattern.test(source)
    ).map(([file]) => file);
    expect(found).toEqual([]);
  });

  it("would catch the pills it replaced", () => {
    const [, table] = SECOND_LOOKS[0]!;
    const [, words] = SECOND_LOOKS[1]!;
    const [, older] = SECOND_LOOKS[2]!;
    const [, pill] = SECOND_LOOKS[3]!;
    const [, styled] = SECOND_LOOKS[4]!;
    expect(older.test("import { ruleTitle, verdictLabel } from")).toBe(true);
    expect(table.test('kind={MODE_TONE["never"]}')).toBe(true);
    expect(words.test('return "Require proposal";')).toBe(true);
    expect(
      pill.test("<StatusPill\n kind={k}\n label={resolveActionRunModeLabel(m)}")
    ).toBe(true);
    expect(
      styled.test('rule.verdict === "auto"\n ? "bg-status-healthy/10"')
    ).toBe(true);
  });
});
