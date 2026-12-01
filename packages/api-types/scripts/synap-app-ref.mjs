/**
 * The commit check-publish-freshness.mjs reads synap-app's package.json at.
 *
 * Backend CI lays app-bases out at the commit the repo-root sibling-pins.json
 * pins (scripts/layout/layout.mjs), so a moving app-bases main cannot turn
 * backend red (founder, 1 Dec 2026, option F of the main-red options). This
 * check reads app-bases over the network, outside that layout, so it takes the
 * same pin: SYNAP_APP_BRANCH when set (a person asking about another ref),
 * else the pin of the repo SYNAP_APP_REPO names, else main (a repo this
 * checkout does not pin). A malformed pins file throws: it never reads main.
 * scripts/ci/sibling-readers.tripwire.test.ts holds it to that.
 */
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  PINS_FILE_NAME,
  loadSiblingPins,
} from "../../../scripts/layout/layout.mjs";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
// app-bases (its old name was first-app): read at its pin when no env names it.
export const DEFAULT_SYNAP_APP_REPO = "Synap-core/app-bases";

/** `{ repo, ref, from }`: where synap-app's package.json is read. */
export function synapAppRef({
  env = process.env,
  pinsFile = join(REPO_ROOT, PINS_FILE_NAME),
} = {}) {
  const repo = env.SYNAP_APP_REPO || DEFAULT_SYNAP_APP_REPO;
  if (env.SYNAP_APP_BRANCH)
    return { repo, ref: env.SYNAP_APP_BRANCH, from: "SYNAP_APP_BRANCH" };
  const pins = loadSiblingPins(pinsFile);
  const row = JSON.parse(readFileSync(pinsFile, "utf8")).repos.find(
    (r) => r.repo === repo
  );
  if (row) return { repo, ref: pins.get(row.dir), from: PINS_FILE_NAME };
  return { repo, ref: "main", from: "main (not pinned)" };
}
