import { execSync } from "child_process";
import { resolve, join, relative } from "path";
import { writeFileSync, readFileSync, existsSync } from "fs";
import { tmpdir } from "os";

import { sortLiteralUnions } from "./sort-literal-unions.mjs";
import { schemaHashOf } from "./schema-hash.mjs";
import { nodeOptionsWithHeap } from "./heap-options.mjs";
import { sortTypeLiteralMembers } from "./sort-type-members.mjs";

const ROOT_DIR = resolve(".");
const API_TYPES_DIR = resolve("../api-types");
const OUTPUT_FILE = join(API_TYPES_DIR, "src/generated.d.ts");
const ENTRY_FILE = join(ROOT_DIR, "src/root.ts");

// `--check` (gen-types:check): a generation FAILURE must fail the check. Without
// it the failure below is deliberately non-fatal (Docker build SIGSEGV), but a
// guard that exits 0 when it could not generate proves nothing: the committed
// file would "match" itself.
const CHECK = process.argv.includes("--check");

// CI test jobs (the Full suite shards) build the workspace to run tests and
// have no use for a regenerated contract file: the Release gate's
// `gen-types:check` (always a full generation, never skipped) is what proves
// the committed file is what the generator produces, and it fails the run on a
// difference. dts-bundle-generator is ~2.5 min of every shard's ~4.4 min build
// (measured 2026-12-31, merge-queue run 52963946723). The monorepo-setup
// action drops this marker file when its `skip-gen-types` input is "true"; a
// shard then reads the committed file, which equals the regenerated one
// whenever the Release gate is green. A marker file, not an env var: turbo
// strips undeclared env vars from a task, and declaring one would change
// every task hash.
const SKIP_MARKER = join(tmpdir(), "synap-ci-skip-gen-types");
if (!CHECK && existsSync(SKIP_MARKER)) {
  console.log(
    "⏭  Skipping API types generation (CI test job; the Release gate's gen-types:check proves the committed file)."
  );
  process.exit(0);
}

console.log("🛠  Generating API types...");

try {
  // Generate types
  // --no-check: Skip type checking for speed (we assume build passed)
  // --project: Use api's tsconfig
  // NODE_OPTIONS: an existing --max-old-space-size (CI sets 8192 on a 16 GB
  // runner) is honoured; else 6144 MB, the same default as the typecheck
  // script, to avoid SIGSEGV in memory-constrained environments (Docker).
  execSync(
    `npx dts-bundle-generator -o "${OUTPUT_FILE}" --project tsconfig.gen-types.json --no-check "${ENTRY_FILE}"`,
    {
      stdio: "inherit",
      cwd: ROOT_DIR,
      env: {
        ...process.env,
        NODE_OPTIONS: nodeOptionsWithHeap(process.env.NODE_OPTIONS),
      },
    }
  );

  // Post-process: specific fixes
  let content = readFileSync(OUTPUT_FILE, "utf-8");

  // Fix 1: SuperJSON transformer type
  content = content.replace(/transformer:\s*false;/, "transformer: any;");

  // Fix 2: unions of literals (text or numbers) in a stable order.
  // dts-bundle-generator prints a union in the order the upstream dists happen to hold it, so two
  // builds of the SAME source (a fresh worktree vs the shared tree's
  // incremental database dist) disagreed — "agent" | "human" vs "human" |
  // "agent" — and every push from a stale tree dirtied the file.
  // Order is meaningless in a literal union, so sort each run of literals.
  content = sortLiteralUnions(content);

  // Fix 3: object type members in a stable order, for the same reason — an
  // inferred object type prints its members in checker order (archivedAt
  // after settings in a fresh CI build, last in an incremental one).
  content = sortTypeLiteralMembers(content);

  writeFileSync(OUTPUT_FILE, content);

  // No hash file is written: the schema hash is derived from this file where
  // it is needed (scripts/schema-hash.mjs), so it can never conflict in a merge.
  console.log(
    `✅ Types generated at ${OUTPUT_FILE} (schema ${schemaHashOf(content)})`
  );
} catch (error) {
  failGeneration(error);
}

// `--check`: the COMMITTED file must be what the generator produces for this
// source. CI runs it on every PR and again in the merge queue, where the source
// is the PR merged with the next main: two PRs that each regenerated the file
// can merge text-cleanly into a file the generator would not produce, and the
// queue run is what keeps that off main. Nothing regenerates it after a merge.
if (CHECK) {
  const rel = relative(ROOT_DIR, OUTPUT_FILE);
  let drift = false;
  try {
    execSync(`git diff --quiet -- "${rel}"`, { cwd: ROOT_DIR });
  } catch {
    drift = true;
  }
  if (drift) {
    // The stat, not the diff: the file is 1.5 MB and its diff helps no one.
    execSync(`git diff --stat -- "${rel}"`, {
      cwd: ROOT_DIR,
      stdio: "inherit",
    });
    console.error(
      [
        "❌ packages/api-types/src/generated.d.ts is not what the generator produces for this source.",
        "   Fix when red: build the workspace dependencies, run `pnpm --filter @synap/api gen-types`,",
        "   and commit packages/api-types/src/generated.d.ts with your change.",
        "   In the merge queue: another PR changed the API surface ahead of yours. Merge main into",
        "   your branch, regenerate, commit, and queue again.",
        "   On a merge conflict in the file: resolve the SOURCE conflicts, take either side of",
        "   generated.d.ts, then regenerate. Never hand-merge it.",
      ].join("\n")
    );
    process.exit(1);
  }
}

function failGeneration(error) {
  // dts-bundle-generator can SIGSEGV in memory-constrained Docker builds.
  // This is non-fatal: the previously-committed generated.d.ts stays in place.
  // Consumers continue to work; types will be refreshed on the next local run.
  const reason = error.signal
    ? `signal ${error.signal}`
    : String(error.message ?? error);
  if (CHECK) {
    console.error(
      `❌ gen-types:check could not generate types (${reason}) - nothing was verified. Fix generation (build deps, tsconfig.gen-types.json) and re-run.`
    );
    process.exit(1);
  }
  console.warn(
    `⚠️  Type generation skipped (${reason}). Using existing generated.d.ts.`
  );
  process.exit(0);
}
