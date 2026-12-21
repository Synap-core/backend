/**
 * One failed-read layout (founder, 16 Dec): `ResourceRowError`, the inline
 * banner with Retry on the right, `compact` inside a row or a card.
 *
 * Refused outside it:
 *  - red words (`text-danger` / `text-status-down`) with a Retry drawn by
 *    hand within a few lines;
 *  - a second error-banner component.
 *
 * A layout that truly cannot be the banner says why with an
 * `own-failure-layout: why` comment within the same few lines. `NOT_YET`
 * lists folders another lane owns; it may only shrink.
 */
import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const APP_ROOT = join(fileURLToPath(new URL(".", import.meta.url)), "..");
const THE_ONE = "app/(admin)/components/resource-row.tsx";

const NOT_YET: Readonly<Record<string, string>> = {
  "app/(admin)/knowhow/": "the Know-how lane owns these pages (UX round 2)",
};

const RED = /\btext-(danger|status-down)\b/;
const RETRY =
  /\bonPress=\{[^}]*(refetch|retry|onRetry)|\bonClick=\{[^}]*(refetch|retry|onRetry)|\bt\("retry"\)|>\s*(Retry|Try again)\s*<|^\s*(Retry|Try again)\s*$/i;
const SECOND_BANNER =
  /\b(function|const)\s+(ErrorBanner|ReadFailed|ReadError|FailedRead|LoadError)\b/;
const NEAR = 6;

function handRolled(source: string, file: string): string[] {
  const lines = source.split("\n");
  return lines.flatMap((line, i) => {
    const around = lines
      .slice(Math.max(0, i - NEAR), i + NEAR + 1)
      .join("\n");
    if (/own-failure-layout:/.test(around)) return [];
    const redRetry =
      RED.test(line) && around.split("\n").some((l) => RETRY.test(l));
    return redRetry || SECOND_BANNER.test(line)
      ? [`${file}:${i + 1}: ${line.trim()}`]
      : [];
  });
}

function sourceFiles(dir: string): string[] {
  return readdirSync(join(APP_ROOT, dir), { withFileTypes: true }).flatMap(
    (entry) => {
      const p = `${dir}/${entry.name}`;
      if (entry.isDirectory()) return sourceFiles(p);
      return /\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name)
        ? [relative(APP_ROOT, join(APP_ROOT, p))]
        : [];
    }
  );
}

const fileSites = (file: string) =>
  handRolled(readFileSync(join(APP_ROOT, file), "utf8"), file);

describe("one failed-read layout", () => {
  const files = sourceFiles("app").filter((f) => f !== THE_ONE);
  const held = (f: string) =>
    !Object.keys(NOT_YET).some((dir) => f.startsWith(dir));

  it("scans the screens (non-vacuity)", () => {
    expect(files.length).toBeGreaterThan(300);
  });

  it.each([
    '<p className="text-status-down">{words}</p>\n<Button onPress={() => void q.refetch()}>',
    '<span className="text-danger">{t("failed")}</span>\n<button>\n  Retry\n</button>',
    "function ErrorBanner() {}",
  ])("can see a hand-rolled one", (source) => {
    expect(handRolled(source, "x").length).toBeGreaterThan(0);
  });

  it("finds none outside the one component", () => {
    expect(files.filter(held).flatMap(fileSites)).toEqual([]);
  });

  it("the ledger only shrinks: each entry still has a site", () => {
    const fixed = Object.keys(NOT_YET).filter(
      (dir) =>
        !files.filter((f) => f.startsWith(dir)).some((f) => fileSites(f).length)
    );
    expect(fixed).toEqual([]);
  });
});
