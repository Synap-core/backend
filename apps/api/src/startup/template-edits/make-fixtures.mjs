/**
 * Write the two versions of each space template the edits trial runs on.
 *
 *   node apps/api/src/startup/template-edits/make-fixtures.mjs \
 *     --live <synap-app tree of what is published> \
 *     --next <synap-app tree of the new version> [--only crm,content-os]
 *     [--october <an older tree>] [--december <an older tree>]
 *
 * `live` is what a pod installed, `next` is what the update brings. Each file
 * (`october` and `december` are what an old pod went through before it, where the
 * template existed.) A file is the package body the catalog serves (`toPackageDefinition`), gzipped.
 * Left out, because no edit touches them and each needs its own catalog entry:
 * connectors, skills and cells, the dependencies on them, and the one automation
 * that calls a connector.
 */
import { createRequire } from "node:module";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { gzipSync } from "node:zlib";

const arg = (name) => {
  const i = process.argv.indexOf(`--${name}`);
  return i < 0 ? undefined : process.argv[i + 1];
};
const SLUGS = (
  arg("only") ??
  "foundation,business-model,marketing-campaign,brand-library,crm,content-os,operations,finance,ecosystem,life-os,meetings-knowledge,builder-workspace,design-system,research-base,research-decision"
).split(",");
/** Their connector (Unipile) is not on the trial's pod. */
const NEEDS_A_CONNECTOR = ["Publish due posts", "LinkedIn conversation ingest"];
const out = join(dirname(fileURLToPath(import.meta.url)), "fixtures");

for (const which of ["october", "december", "live", "next"]) {
  const tree = arg(which);
  if (!tree) continue;
  const pkg = resolve(tree, "packages/workspace-templates");
  const { buildSync } = createRequire(join(pkg, "package.json"))("esbuild");
  const file = join(mkdtempSync(join(tmpdir(), "tpl-")), "templates.mjs");
  buildSync({
    entryPoints: [join(pkg, "src/index.ts")],
    bundle: true,
    platform: "node",
    format: "esm",
    outfile: file,
    logLevel: "error",
  });
  const { toPackageDefinition } = await import(pathToFileURL(file).href);
  for (const slug of SLUGS) {
    let body;
    try {
      body = toPackageDefinition(slug);
    } catch (err) {
      if (which === "live" || which === "next") throw err;
      console.log(`${which}: no ${slug} (${err.message})`);
      continue;
    }
    if (!body) continue;
    delete body.capabilities;
    delete body.skills;
    delete body.cells;
    body.automations = (body.automations ?? []).filter(
      (a) => !NEEDS_A_CONNECTOR.includes(a.name)
    );
    body.dependencies = (body.dependencies ?? []).filter(
      (d) => (d.kind ?? "workspace") === "workspace"
    );
    writeFileSync(
      join(out, `${slug}.${which}.json.gz`),
      gzipSync(JSON.stringify(body), { level: 9 })
    );
  }
}
