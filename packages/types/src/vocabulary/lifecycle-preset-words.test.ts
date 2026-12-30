/**
 * Every status key a shipped lifecycle preset uses has its own English row and
 * French word, so no French reader meets a humanized English key.
 *
 * The keys are DERIVED from the catalog's presets (synap-app, checked out
 * beside this repo), never listed here: a preset that gains a step reds this.
 */
import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import { STATUS_LABELS, resolveStatusLabel } from "./index.js";
import { vocabularyFr } from "./catalog.fr.js";

const REPOS = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../../../../.."
);
const PRESETS = join(
  REPOS,
  "synap-app/packages/workspace-templates/src/lifecycle-presets.ts"
);

async function presetKeys(): Promise<string[]> {
  if (!existsSync(PRESETS))
    throw new Error(
      `Cannot find ${PRESETS}: this guard derives the status keys from the catalog presets, so it needs synap-app checked out BESIDE synap-backend.`
    );
  const { BASE_LIFECYCLES } = (await import(pathToFileURL(PRESETS).href)) as {
    BASE_LIFECYCLES: Record<string, readonly { key: string }[]>;
  };
  return [
    ...new Set(
      Object.values(BASE_LIFECYCLES).flatMap((steps) => steps.map((s) => s.key))
    ),
  ].sort();
}

describe("lifecycle preset status words", () => {
  it("names every preset status key in English and French", async () => {
    const keys = await presetKeys();
    expect(keys.length).toBeGreaterThan(40);

    const fr: Readonly<Record<string, string>> = vocabularyFr;
    expect(keys.filter((k) => !Object.hasOwn(STATUS_LABELS, k))).toEqual([]);
    expect(keys.filter((k) => !fr[`status.${k}`])).toEqual([]);
    for (const key of keys) {
      expect(resolveStatusLabel(key, "fr")).toBe(fr[`status.${key}`]);
    }
  });
});
