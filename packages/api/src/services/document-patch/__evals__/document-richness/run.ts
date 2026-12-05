/**
 * Score saved documents against `prompts.json`. No model call here: run each
 * prompt in a fresh agent, read back what it saved (synap_get_document), and
 * write a JSON file `{ "<prompt id>": { "content": "<raw markdown>",
 * "diagnostics": [...] } }`; optionally a second file holding the fixture
 * pod's decision entity ids (a JSON array). Then:
 *
 *   pnpm --filter @synap/api exec tsx \
 *     src/services/document-patch/__evals__/document-richness/run.ts outputs.json [decision-ids.json]
 *
 * Exit 1 when any prompt fails. Not run against a live model yet (NEEDS-DOGFOOD).
 */
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  checkAll,
  RICHNESS_RULES,
  type RichnessInput,
  type RichnessPrompt,
} from "./check.js";

const here = dirname(fileURLToPath(import.meta.url));
const prompts = JSON.parse(
  readFileSync(resolve(here, "prompts.json"), "utf8")
) as RichnessPrompt[];
const [file, idsFile] = process.argv.slice(2);
if (!file) {
  console.error("usage: run.ts <outputs.json> [decision-ids.json]");
  process.exit(2);
}
const outputs = JSON.parse(readFileSync(file, "utf8")) as Record<
  string,
  RichnessInput
>;
const decisionIds = idsFile
  ? new Set(JSON.parse(readFileSync(idsFile, "utf8")) as string[])
  : undefined;
const { verdicts, passed, total } = checkAll(prompts, outputs, decisionIds);
for (const v of verdicts) {
  console.log(`${v.pass ? "PASS" : "FAIL"} ${v.id}`);
  for (const r of RICHNESS_RULES)
    console.log(
      `  ${v.rules[r].pass ? "ok  " : "FAIL"} ${r}: ${v.rules[r].reason}`
    );
}
console.log(`${passed}/${total} passed`);
process.exit(passed === total ? 0 : 1);
