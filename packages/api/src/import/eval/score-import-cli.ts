/**
 * Score import proposals against an answer key.
 *
 *   npx tsx packages/api/src/import/eval/score-import-cli.ts \
 *     --key key.json --proposal a.json [--proposal b.json ...] [--out dir]
 *
 * A proposal file is the Hub REST response (the object with `data`) or `data`
 * itself. With `--out`, writes `report.json` and `report.md` there; without it,
 * prints the Markdown. A key or proposal holds the imported notes' words, and
 * so does the report: keep them out of the repository.
 */

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { renderEvalMarkdown, scoreImport } from "./score-import.js";

const { values } = parseArgs({
  options: {
    key: { type: "string" },
    proposal: { type: "string", multiple: true },
    out: { type: "string" },
  },
});

if (!values.key || !values.proposal?.length) {
  process.stderr.write(
    "usage: score-import-cli --key key.json --proposal a.json [--proposal b.json] [--out dir]\n"
  );
  process.exit(2);
}

const read = (path: string) => JSON.parse(readFileSync(path, "utf8"));
const report = scoreImport(
  read(values.key),
  values.proposal.map((path) => {
    const json = read(path);
    return json.data ?? json;
  })
);
const markdown = renderEvalMarkdown(report);

if (values.out) {
  mkdirSync(values.out, { recursive: true });
  writeFileSync(
    join(values.out, "report.json"),
    `${JSON.stringify(report, null, 2)}\n`
  );
  writeFileSync(join(values.out, "report.md"), markdown);
}
process.stdout.write(markdown);
