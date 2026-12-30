/**
 * The OFFICIAL agent templates, as Synap's catalog states them: the catalog's
 * own files, written into `official-agents.generated.ts` by
 * `scripts/ci/official-agents.mjs` (CI compares the two), and the ones
 * app-bases main has no file for yet, written here.
 *
 * Two readers:
 *  - the harness registry's FLOOR (`../agents/harnesses.ts`): what a pod whose
 *    catalog has not installed its templates yet knows of each program;
 *  - the leaf's own test: every official template parses.
 *
 * Pure data: no import but types and that file.
 */

import type { AgentSpec } from "./index.js";
import { CATALOG_AGENT_TEMPLATES } from "./official-agents.generated.js";

export interface OfficialAgentTemplate {
  /** The catalog package slug (`meta.slug`). */
  slug: string;
  /** `meta.name`: how a person calls it. */
  name: string;
  /** `spec`, as published (`definition.agent`), in the schema's read shape. */
  spec: AgentSpec;
}

/**
 * Official, but only on a branch of app-bases. Once its file is on main, the
 * generated list holds it too and `harness-floor.test.ts` fails on the double:
 * delete the entry here.
 */
const NOT_IN_THE_CATALOG_YET: readonly OfficialAgentTemplate[] = [
  {
    slug: "antigravity",
    name: "Antigravity",
    spec: {
      harness: "antigravity",
      aliases: ["agy"],
      worker: true,
      tried: true,
      detect: {
        bins: ["agy"],
        homePaths: [".gemini/antigravity", ".gemini/config"],
      },
      wake: {
        program: "agy",
        args: ["--sandbox", "--dangerously-skip-permissions", "-p", "{prompt}"],
        params: { prompt: { type: "text", required: true } },
      },
      mcp: {
        config: "~/.gemini/config/mcp_config.json",
        format: "json",
        key: "mcpServers",
        entry: "url-headers",
      },
      toolProfile: "entry",
      toolGroups: ["read"],
      practices: { skills: ["synap"] },
    },
  },
];

export const OFFICIAL_AGENT_TEMPLATES: readonly OfficialAgentTemplate[] = [
  ...NOT_IN_THE_CATALOG_YET,
  ...CATALOG_AGENT_TEMPLATES,
];

/** The official template of a harness (`spec.harness`), or null. */
export function officialAgentTemplateOf(
  harness: string | null | undefined
): OfficialAgentTemplate | null {
  return (
    OFFICIAL_AGENT_TEMPLATES.find((t) => t.spec.harness === harness) ?? null
  );
}
