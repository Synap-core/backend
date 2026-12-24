/**
 * The OFFICIAL agent templates as Synap's catalog publishes them: `meta.slug`,
 * `meta.name` and `spec` of each
 * `synap-app/packages/workspace-templates/agents/*.agent.yaml`, copied at the
 * commit in {@link OFFICIAL_AGENT_TEMPLATES_SOURCE}. ONE copy in this repo.
 *
 * Two readers:
 *  - the harness registry's FLOOR (`../agents/harnesses.ts`): what a pod whose
 *    catalog has not installed its templates yet knows of each program. Its
 *    wake and run are read from here; its label, launch, reopen and doors are
 *    pinned to here by `harness-floor.test.ts`;
 *  - the leaf's own test: every official template parses.
 *
 * Re-copy it when a catalog agent yaml changes (each `spec` as published, its
 * `meta.name` beside it), and say the new commit below. Nothing checks that
 * this copy still equals the catalog's yaml (no parity test exists in either
 * repo): the re-copy is a step of the catalog change's landing.
 *
 * Pure data: no import but types.
 */

import type { AgentSpec } from "./index.js";

export const OFFICIAL_AGENT_TEMPLATES_SOURCE =
  "synap-app@53523166d packages/workspace-templates/agents/*.agent.yaml";

export interface OfficialAgentTemplate {
  /** The catalog package slug (`meta.slug`). */
  slug: string;
  /** `meta.name`: how a person calls it. */
  name: string;
  /** `spec`, as published (`definition.agent`), in the schema's read shape. */
  spec: AgentSpec;
}

export const OFFICIAL_AGENT_TEMPLATES: readonly OfficialAgentTemplate[] = [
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
  {
    slug: "chatgpt",
    name: "ChatGPT",
    spec: {
      harness: "chatgpt",
      worker: false,
      tried: false,
      practices: { skills: ["synap"] },
    },
  },
  {
    slug: "claude-code",
    name: "Claude Code",
    spec: {
      harness: "claude-code",
      worker: true,
      tried: true,
      detect: {
        bins: ["claude"],
        homePaths: [".claude.json", ".claude"],
      },
      wake: {
        program: "claude",
        args: ["-p", "{prompt}", "--output-format", "stream-json", "--verbose"],
        params: {
          prompt: { type: "text", required: true },
          model: { type: "model" },
        },
        env: { strip: ["ANTHROPIC_API_KEY"] },
      },
      practices: { skills: ["synap"] },
    },
  },
  {
    slug: "claude-desktop",
    name: "Claude Desktop",
    spec: {
      harness: "claude-desktop",
      worker: false,
      tried: false,
      practices: { skills: ["synap"] },
    },
  },
  {
    slug: "codex",
    name: "Codex",
    spec: {
      harness: "codex",
      worker: true,
      tried: false,
      detect: { bins: ["codex"], homePaths: [".codex"] },
      wake: {
        program: "codex",
        args: ["exec", "{prompt}"],
        params: { prompt: { type: "text", required: true } },
      },
      practices: { skills: ["synap"] },
    },
  },
  {
    slug: "cursor",
    name: "Cursor",
    spec: {
      harness: "cursor",
      worker: false,
      tried: false,
      detect: { homePaths: [".cursor"] },
      practices: { skills: ["synap"] },
    },
  },
  {
    slug: "discord",
    name: "Discord",
    spec: {
      harness: "discord",
      worker: false,
      tried: false,
      practices: { skills: ["synap"] },
    },
  },
  {
    slug: "generic",
    name: "Generic",
    spec: {
      harness: "generic",
      worker: false,
      tried: false,
      practices: { skills: ["synap"] },
    },
  },
  {
    slug: "goose",
    name: "Goose",
    spec: {
      harness: "goose",
      worker: false,
      tried: false,
      practices: { skills: ["synap"] },
    },
  },
  {
    slug: "grok",
    name: "Grok",
    spec: {
      harness: "grok",
      worker: false,
      tried: false,
      practices: { skills: ["synap"] },
    },
  },
  {
    slug: "hermes",
    name: "Hermes Agent",
    spec: {
      harness: "hermes",
      worker: true,
      tried: true,
      wake: {
        program: "hermes",
        args: ["chat", "-q", "{prompt}"],
        params: { prompt: { type: "text", required: true } },
      },
      mcp: {
        config: "~/.hermes/config.yaml",
        format: "yaml",
        key: "mcp_servers",
        entry: "url-headers",
      },
      toolProfile: "entry",
      toolGroups: ["read"],
      practices: { skills: ["synap"] },
    },
  },
  {
    slug: "opencode",
    name: "OpenCode",
    spec: {
      harness: "opencode",
      worker: false,
      tried: false,
      practices: { skills: ["synap"] },
    },
  },
  {
    slug: "openwebui",
    name: "Open WebUI",
    spec: {
      harness: "openwebui",
      worker: false,
      tried: false,
      practices: { skills: ["synap"] },
    },
  },
  {
    slug: "proton-agent",
    name: "Proton",
    spec: {
      harness: "proton",
      worker: false,
      tried: false,
      practices: { skills: ["synap"] },
    },
  },
  {
    slug: "raycast",
    name: "Raycast",
    spec: {
      harness: "raycast",
      worker: false,
      tried: false,
      practices: { skills: ["synap"] },
    },
  },
  {
    slug: "vscode",
    name: "VS Code",
    spec: {
      harness: "vscode",
      worker: false,
      tried: false,
      practices: { skills: ["synap"] },
    },
  },
  {
    slug: "windsurf",
    name: "Windsurf",
    spec: {
      harness: "windsurf",
      worker: false,
      tried: false,
      practices: { skills: ["synap"] },
    },
  },
  {
    slug: "zed",
    name: "Zed",
    spec: {
      harness: "zed",
      worker: false,
      tried: false,
      practices: { skills: ["synap"] },
    },
  },
];

/** The official template of a harness (`spec.harness`), or null. */
export function officialAgentTemplateOf(
  harness: string | null | undefined
): OfficialAgentTemplate | null {
  return (
    OFFICIAL_AGENT_TEMPLATES.find((t) => t.spec.harness === harness) ?? null
  );
}
