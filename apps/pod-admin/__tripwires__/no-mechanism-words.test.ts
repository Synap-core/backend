/**
 * Say what a person gets, not the mechanism (P2 slice 8; vocabulary.md).
 *
 * "Hub Protocol" is the pod's wire protocol for agents. It reached people as
 * a title, a chip and a hint on nine sites (a space's former Connections tab,
 * its former add-connection modal, an issuer review's scopes, the keys list). No line
 * of the console's code outside a comment may say it now.
 *
 * And the words of the one Connect surface (Accounts, its landing, the
 * account section, the new-secret field) never name the plumbing: no
 * "token", "connector", "integration", "broker", "Nango", "control plane"
 * (en) or "jeton", "connecteur", "intégration", "intermédiaire" (fr) in
 * their catalogs. A catalog KEY may name it (`noBroker.mark`: one word,
 * no boundary inside it); the words people read may not.
 *
 * The scanned set is DERIVED: every non-test source file of the app.
 */
import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const APP_ROOT = join(fileURLToPath(new URL(".", import.meta.url)), "..");
const SKIP_DIRS = new Set(["node_modules", ".next", ".turbo", "coverage"]);

function sourceFiles(dir: string = APP_ROOT): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (!SKIP_DIRS.has(entry.name))
        out.push(...sourceFiles(join(dir, entry.name)));
    } else if (
      /\.(ts|tsx)$/.test(entry.name) &&
      !/\.test\.tsx?$/.test(entry.name)
    ) {
      out.push(join(dir, entry.name));
    }
  }
  return out;
}

/** A line of code, its comment part dropped (`//` to the end, `*` lines). */
function codeOf(line: string): string {
  const t = line.trim();
  if (t.startsWith("*") || t.startsWith("/*") || t.startsWith("//")) return "";
  const at = line.indexOf("// ");
  return at >= 0 ? line.slice(0, at) : line;
}

const CONNECT_CATALOGS = [
  "app/(admin)/accounts/_lib/copy.ts",
  "app/_lib/connect/copy.ts",
  "app/_lib/secret/copy.ts",
];
const PLUMBING =
  /\b(tokens?|connectors?|integrations?|brokers?|nango|control[ -]plane|jetons?|connecteurs?|intégrations?|intermédiaires?)\b/i;

describe("no mechanism words in what people read", () => {
  const files = sourceFiles().map((f) => relative(APP_ROOT, f));
  const read = (f: string) => readFileSync(join(APP_ROOT, f), "utf8");

  it("scans the whole app (non-vacuity)", () => {
    expect(files.length).toBeGreaterThan(200);
    for (const f of CONNECT_CATALOGS) expect(files).toContain(f);
  });

  it('no code line says "Hub Protocol"', () => {
    const strays = files.flatMap((f) =>
      read(f)
        .split("\n")
        .flatMap((line, i) =>
          /Hub Protocol/.test(codeOf(line)) ? [`${f}:${i + 1}`] : []
        )
    );
    expect(strays).toEqual([]);
  });

  it("the Connect surface's catalogs name no plumbing", () => {
    const strays = CONNECT_CATALOGS.flatMap((f) =>
      read(f)
        .split("\n")
        .flatMap((line, i) =>
          PLUMBING.test(codeOf(line)) ? [`${f}:${i + 1}: ${line.trim()}`] : []
        )
    );
    expect(strays).toEqual([]);
  });

  it("the plumbing pattern catches each word it names (non-vacuity)", () => {
    for (const said of [
      "No connection broker is configured on this pod.",
      "your own broker key (a Nango key, for example)",
      "the Synap control plane",
      "Aucun intermédiaire de connexion",
      "a connector",
      "une intégration",
    ]) {
      expect(PLUMBING.test(said), said).toBe(true);
    }
    for (const fine of [
      '"noBroker.mark": "Not set up",',
      "Accounts can’t be connected here yet.",
    ]) {
      expect(PLUMBING.test(fine), fine).toBe(false);
    }
  });
});
