/**
 * The catalog as the source tripwires read it: every capability template in
 * `synap-app/packages/workspace-templates/capabilities/` (in CI: app-bases at
 * its `sibling-pins.json` pin), checked out beside this repo. Shared by
 * `sources-declare-intake-kinds.tripwire.test.ts` and
 * `sources-honour-the-source-contract.tripwire.test.ts`, so both read the
 * SAME set: a source is a catalog tool that declares `metadata.sync.kinds`.
 */
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

/** From packages/api/src/__tripwires__/_lib up to the monorepo root (Code/synap). */
const REPO_ROOT = join(import.meta.dirname, "../../../../../..");

export const CATALOG = join(
  REPO_ROOT,
  "synap-app/packages/workspace-templates/capabilities"
);

export type CatalogTool = {
  name?: unknown;
  credentialRef?: unknown;
  config?: { transport?: unknown; baseUrl?: unknown } | null;
  metadata?: {
    service?: unknown;
    sync?: { kinds?: Record<string, { arrival?: unknown } | undefined> };
  } | null;
};

export type CatalogCapability = {
  file: string;
  key: string;
  /** The template's `meta.name` (what the catalog lists). */
  metaName: string | null;
  definition: { name?: unknown; tools?: CatalogTool[] };
};

export const catalogAvailable = existsSync(CATALOG);

export const CAPS: CatalogCapability[] = catalogAvailable
  ? readdirSync(CATALOG)
      .filter((f) => f.endsWith(".capability.json"))
      .sort()
      .map((f) => {
        const m = JSON.parse(readFileSync(join(CATALOG, f), "utf8")) as {
          meta?: { name?: unknown };
          spec?: { key?: string; name?: unknown; tools?: CatalogTool[] };
        };
        return {
          file: f,
          key: m.spec?.key ?? f,
          metaName: typeof m.meta?.name === "string" ? m.meta.name : null,
          definition: m.spec ?? {},
        };
      })
  : [];

export const declaredKinds = (t: CatalogTool): string[] =>
  Object.keys(t.metadata?.sync?.kinds ?? {});

/** Every catalog tool that declares an intake kind: the catalog's sources. */
export function catalogSources(): Array<{
  cap: CatalogCapability;
  tool: CatalogTool;
}> {
  return CAPS.flatMap((cap) =>
    (cap.definition.tools ?? [])
      .filter((tool) => declaredKinds(tool).length > 0)
      .map((tool) => ({ cap, tool }))
  );
}

/** Every `.ts` source file under `dir` (tests and build output left out). */
export function walk(dir: string): string[] {
  const out: string[] = [];
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, e.name);
    if (e.isDirectory()) {
      if (e.name === "node_modules" || e.name === "dist") continue;
      out.push(...walk(full));
    } else if (/\.tsx?$/.test(e.name) && !/\.(test|spec)\.tsx?$/.test(e.name))
      out.push(full);
  }
  return out;
}
