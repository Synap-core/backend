/**
 * Writes the witness files (`../../instruction-pack.witness.test.ts`) from
 * `input.json`, by running OTHER code than the code they test:
 *   - the turn readers: the intelligence service's own loaders, from the
 *     sources of a checkout of it (`<is>`; the files were written at 83868e70);
 *   - the readers that connect: `standingBlockFor` of a backend checkout from
 *     before the pack (`<pod>`; written at bbf9f307).
 *
 *   node generate.mjs <is checkout> <pod checkout>
 *
 * Only pure code runs: what reads a pod, a database or a config is replaced by
 * the stubs below, which answer with `input.json`. No network, no database.
 */
import { createRequire } from "node:module";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const [is, pod] = process.argv.slice(2).map((p) => path.resolve(p));
if (!is || !pod) {
  console.error("node generate.mjs <is checkout> <pod checkout>");
  process.exit(2);
}
const requireHere = createRequire(import.meta.url);
// Not a direct dependency: vite brings it.
const { build } = createRequire(requireHere.resolve("vite"))("esbuild");

const input = JSON.parse(
  readFileSync(path.join(HERE, "input.json"), "utf8"),
  (_key, v) =>
    v && typeof v === "object" && "times" in v ? v.text.repeat(v.times) : v
);
const write = (file, text) => writeFileSync(path.join(HERE, file), text);

const LOG = `export const createLogger = () => ({ debug() {}, info() {}, warn() {}, error() {} });`;
/** By the end of the import path; anything else not in REAL is an empty stub. */
const STUBS = {
  // The service's.
  "clients/hub-protocol": `export const getHubClient = () => ({ getSystemSkills: async () => globalThis.witness.system });`,
  "lib/customer-context": `export const hasPodCredential = () => true; export const podDelegationFor = () => undefined;`,
  "executors/skills-executor": `export const skillsExecutor = { fetchUserSkills: async () => globalThis.witness.rows };`,
  "lib/logger": LOG,
  // The pod's.
  "./agent-reach": `export const loadAgent = async () => globalThis.witness.agent;
    export const readTurnInputs = async () => globalThis.witness.inputs;
    export const reachDelivery = () => "connects";`,
  "rules/index": `export const STANDING_RULES_TIER_TOKENS = 2000;`,
  "@synap-core/core": LOG,
  "@synap/database/schema": `export const agentStandingServed = {}, focusSessions = {};`,
  "@synap/database": `export const runWithGrant = (_g, f) => f(); export const getRequestGrant = () => undefined;
    export const db = {}, focusSessions = {}, and = () => {}, eq = () => {};`,
  "grant-door-fence": `export const isFencedGrant = () => false, LOAD_SKILL = "", mcpToolAllowed = () => true;`,
  "@trpc/server": `export class TRPCError extends Error {}`,
};
/** The code under which the files are written, by the end of its path. */
const REAL =
  /(dynamic-skill-loader|stored-personality|prompt-sections|skill-loader|context-budget|tool-categories|standing-delivery|standing-for-agent|turn-tiers|reply-cap-budget)$/;
const EMPTY = `module.exports = new Proxy({}, { get: (_t, k) => k === "__esModule" ? false : function () {} });`;

async function run(out, entry, resolveDir) {
  const outfile = path.join(out, "run.mjs");
  const types = path.join(pod, "packages/types/src");
  await build({
    stdin: { contents: entry, resolveDir, loader: "ts" },
    bundle: true,
    platform: "node",
    format: "esm",
    outfile,
    logLevel: "error",
    plugins: [
      {
        name: "witness",
        setup(b) {
          b.onResolve({ filter: /.*/ }, (a) => {
            if (a.path.startsWith("node:") || /^(fs|path|url|crypto)$/.test(a.path))
              return { path: a.path, external: true };
            const p = a.path.replace(/\.js$/, "");
            if (p === "zod") return { path: requireHere.resolve("zod") };
            if (a.importer.includes("node_modules")) return undefined;
            if (p.startsWith("@synap-core/types/"))
              return { path: path.join(types, p.slice(18), "index.ts") };
            const file = `${path.resolve(a.resolveDir, p)}.ts`;
            if (REAL.test(p) && existsSync(file)) return { path: file };
            if (a.importer.startsWith(types)) return undefined;
            const stub = Object.keys(STUBS).find((s) => p.endsWith(s));
            return { path: stub ?? p, namespace: "stub" };
          });
          b.onLoad({ filter: /.*/, namespace: "stub" }, (a) => ({
            contents: STUBS[a.path] ?? EMPTY,
            loader: "js",
          }));
        },
      },
    ],
  });
  return import(`${pathToFileURL(outfile)}?${Date.now()}`);
}

const temp = mkdtempSync(path.join(tmpdir(), "witness-"));
try {
  // ── The turn readers: the service's loaders. Its bundled catalogue is read
  // beside the running file, so ours stands there.
  const forIs = path.join(temp, "is");
  mkdirSync(path.join(forIs, "baseline"), { recursive: true });
  writeFileSync(
    path.join(forIs, "baseline/_teaching.json"),
    JSON.stringify(input.teaching)
  );
  globalThis.witness = {
    rows: input.rows,
    system: input.rows.filter((r) => (r.slug ?? "").startsWith("system/")),
  };
  const S = await run(
    forIs,
    `export * from "./tools/dynamic-skill-loader";
     export * from "./agents/base/stored-personality";
     export * from "./skills/skill-loader";`,
    path.join(is, "apps/intelligence-hub/src")
  );
  const hub = {
    orient: async () => ({
      brief: {
        skills: input.spaceAlwaysSlugs.map((slug) => ({ slug, mode: "always" })),
      },
    }),
  };
  const podConfig = { dataPodUrl: "https://pod.example", dataPodApiKey: "none" };
  await S.__refreshSkillCatalogForTest(podConfig);
  const type = input.turnAgentType;
  const block = (generated) =>
    S.loadInstructionSkillsContent(
      "u",
      input.workspaceId,
      hub,
      type,
      undefined,
      generated
    );
  const guides = () =>
    S.loadSystemSkills(
      input.sentTools,
      { agentType: type, grantedToolNames: input.sentTools },
      podConfig
    ) ?? "";
  // A live turn, in the order of `agent.ts`.
  const live = async (personality) =>
    S.applyPersonalityOverlay(
      (await block("apart")) +
        (await S.loadPersonalitySkills(
          personality,
          (ref) => S.loadForcedSkillContent("u", ref, input.workspaceId, hub),
          () => {}
        )) +
        guides(),
      { personality }
    ) +
    "\n\n=== AFTER THE HISTORY: rewritten about once a minute ===" +
    (await S.loadGeneratedSkillsContent("u", input.workspaceId, hub, type)) +
    "\n";
  write("app-question.txt", await live(null));
  write("pod-chat.txt", await live({ ...input.personality, modelTier: null }));
  write("playbook-run.txt", `${await block("inline")}\n`);
  write("background-task.txt", `${await block("inline")}${guides()}\n`);

  // ── The readers that connect: the pod's delivery, before the pack.
  const forPod = path.join(temp, "pod");
  mkdirSync(forPod);
  const P = await run(
    forPod,
    `export * from "./standing-delivery";`,
    path.join(pod, "packages/api/src/services/knowhow")
  );
  for (const [file, agentType, personality] of [
    ["connected-agent.txt", "hermes", null],
    ["coding-agent.txt", "claude-code", input.personality],
  ]) {
    globalThis.witness.agent = {
      id: "agent-1",
      name: "Outside",
      createdByUserId: "person-1",
      agentType,
    };
    globalThis.witness.inputs = {
      rows: input.rows,
      spaceAlwaysSlugs: input.spaceAlwaysSlugs,
      personality,
      unavailable: [],
    };
    const { text, ...rest } = await P.standingBlockFor({
      agentUserId: "agent-1",
      personUserId: "person-1",
      workspaceId: input.workspaceId,
    });
    write(
      file,
      `${JSON.stringify(rest, null, 2)}\n\n=== text ===\n${text}\n`
    );
  }
} finally {
  rmSync(temp, { recursive: true, force: true });
}
