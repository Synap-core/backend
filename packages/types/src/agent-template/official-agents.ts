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
  "synap-app@73b588132 packages/workspace-templates/agents/*.agent.yaml";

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
      practices: {
        skills: ["synap"],
      },
      mark: "chatgpt",
      connect: {
        needsComputer: false,
        address: "managed",
        method: "steps",
        steps: [
          "On the web, open chatgpt.com/plugins.",
          "Select the plus button, then Add custom MCP server.",
          "Enter a name, and {mcpUrl} as the Server URL.",
          "Set authentication to OAuth.",
          "Accept the risk warning, then select Create as a plugin.",
          "Install the plugin before using it in a conversation.",
        ],
        docs: "https://developers.openai.com/api/docs/guides/developer-mode",
        checked: "2026-12-23",
        rank: 1,
      },
      doors: ["account", "pod"],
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
          prompt: {
            type: "text",
            required: true,
          },
          model: {
            type: "model",
          },
        },
        env: {
          strip: ["ANTHROPIC_API_KEY"],
        },
      },
      practices: {
        skills: ["synap"],
      },
      mark: "claude-code",
      connect: {
        needsComputer: true,
        address: "both",
        method: "command",
        command: "claude mcp add --transport http {name} {mcpUrl}",
        docs: "https://code.claude.com/docs/en/mcp",
        checked: "2026-12-23",
        rank: 3,
      },
      accepts: ["code", "work-folder"],
      run: {
        output: "stream-json",
        verdict: "worker-result-line",
        sessionArgs: ["--session-id", "{sessionId}"],
        resumeArgs: ["--resume", "{resumeId}"],
        mcpArgs: ["--strict-mcp-config", "--mcp-config", "{mcpConfig}"],
        isolateArgs: ["--setting-sources", "user"],
      },
      timeoutSeconds: 10800,
      requires: {
        login: {
          program: "claude",
          args: ["auth", "status"],
          okExit: 0,
        },
      },
      launch: {
        program: "claude",
        modelFlag: "--model",
      },
      reopen: {
        idPattern:
          "^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$",
        args: ["--resume", "{id}"],
      },
      doors: ["account", "pod"],
    },
  },
  {
    slug: "claude-desktop",
    name: "Claude Desktop",
    spec: {
      harness: "claude-desktop",
      worker: false,
      tried: false,
      practices: {
        skills: ["synap"],
      },
      mark: "claude-desktop",
      connect: {
        needsComputer: false,
        address: "managed",
        method: "steps",
        steps: [
          "Open claude.ai/customize/connectors.",
          "Select Add, then Add custom connector.",
          "Enter {mcpUrl} as the server URL and select Continue.",
          "Keep OAuth as the sign-in method, then select Add.",
          "In a chat, use the plus button, then Connectors, to turn it on.",
        ],
        docs: "https://support.claude.com/en/articles/11175166-get-started-with-custom-connectors-using-remote-mcp",
        checked: "2026-12-23",
        rank: 2,
      },
      detect: {
        homePaths: ["Library/Application Support/Claude"],
      },
      doors: ["pod"],
    },
  },
  {
    slug: "codex",
    name: "Codex",
    spec: {
      harness: "codex",
      worker: true,
      tried: false,
      detect: {
        bins: ["codex"],
        homePaths: [".codex"],
      },
      wake: {
        program: "codex",
        args: [
          "exec",
          "--skip-git-repo-check",
          "--sandbox",
          "workspace-write",
          "{prompt}",
        ],
        params: {
          prompt: {
            type: "text",
            required: true,
          },
        },
      },
      mcp: {
        config: "~/.codex/config.toml",
        format: "toml",
        key: "mcp_servers",
        entry: "url-env-headers",
      },
      practices: {
        skills: ["synap"],
      },
      mark: "codex",
      connect: {
        needsComputer: true,
        address: "both",
        method: "steps",
        steps: [
          "Open ~/.codex/config.toml.",
          'Add a table [mcp_servers.{name}] with url = "{mcpUrl}".',
          "Run codex mcp login {name} and sign in in the browser.",
        ],
        docs: "https://learn.chatgpt.com/docs/extend/mcp?surface=cli",
        checked: "2026-12-23",
        rank: 5,
      },
      accepts: ["code", "work-folder"],
      run: {
        output: "text",
        verdict: "worker-result-line",
      },
      requires: {
        login: {
          program: "codex",
          args: ["login", "status"],
          okExit: 0,
        },
      },
      launch: {
        program: "codex",
        modelFlag: "--model",
      },
      reopen: {
        idPattern:
          "^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$",
        args: ["resume", "{id}"],
      },
      doors: ["pod"],
    },
  },
  {
    slug: "cursor",
    name: "Cursor",
    spec: {
      harness: "cursor",
      worker: false,
      tried: false,
      detect: {
        homePaths: [".cursor"],
      },
      practices: {
        skills: ["synap"],
      },
      mark: "cursor",
      connect: {
        needsComputer: true,
        address: "pod",
        method: "cli",
        checked: "2026-12-23",
        rank: 4,
      },
      doors: ["account", "pod"],
    },
  },
  {
    slug: "discord",
    name: "Discord",
    spec: {
      harness: "discord",
      worker: false,
      tried: false,
      practices: {
        skills: ["synap"],
      },
      mark: "discord",
      doors: ["pod"],
    },
  },
  {
    slug: "generic",
    name: "Generic",
    spec: {
      harness: "generic",
      worker: false,
      tried: false,
      practices: {
        skills: ["synap"],
      },
      connect: {
        needsComputer: false,
        address: "managed",
        method: "steps",
        steps: [
          "Open the connectors or MCP servers settings of your AI.",
          "Add a remote (HTTP) MCP server and enter {mcpUrl} as its URL.",
          "Sign in when it asks.",
        ],
        checked: "2026-12-23",
        rank: 15,
      },
      doors: ["pod"],
    },
  },
  {
    slug: "goose",
    name: "Goose",
    spec: {
      harness: "goose",
      worker: false,
      tried: false,
      practices: {
        skills: ["synap"],
      },
      mark: "goose",
      connect: {
        needsComputer: true,
        address: "managed",
        method: "deeplink",
        deeplink:
          "goose://extension?url={mcpUrl}&type=streamable_http&name={name}",
        docs: "https://goose-docs.ai/docs/getting-started/using-extensions",
        checked: "2026-12-23",
        rank: 9,
      },
      detect: {
        bins: ["goose"],
        homePaths: [".config/goose"],
      },
      launch: {
        program: "goose",
      },
      reopen: {
        idPattern: "^[0-9]{8}_[0-9]+$",
        args: ["session", "--resume", "--session-id", "{id}"],
      },
      doors: ["pod"],
    },
  },
  {
    slug: "grok",
    name: "Grok",
    spec: {
      harness: "grok",
      worker: true,
      tried: false,
      practices: {
        skills: ["synap"],
      },
      mark: "grok",
      connect: {
        needsComputer: true,
        address: "pod",
        method: "cli",
        checked: "2026-12-23",
        rank: 14,
      },
      detect: {
        bins: ["grok"],
        homePaths: [".grok"],
      },
      mcp: {
        config: "~/.grok/config.toml",
        format: "toml",
        key: "mcp_servers",
        entry: "url-headers",
      },
      wake: {
        program: "grok",
        args: ["-p", "{prompt}"],
        params: {
          prompt: {
            type: "text",
            required: true,
          },
        },
      },
      launch: {
        program: "grok",
        modelFlag: "--model",
      },
      reopen: {
        idPattern:
          "^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$",
        args: ["--resume", "{id}"],
      },
      doors: ["pod"],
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
        params: {
          prompt: {
            type: "text",
            required: true,
          },
        },
      },
      mcp: {
        config: "~/.hermes/config.yaml",
        format: "yaml",
        key: "mcp_servers",
        entry: "url-headers",
      },
      toolProfile: "entry",
      toolGroups: ["read"],
      practices: {
        skills: ["synap"],
      },
      mark: "hermes",
      connect: {
        needsComputer: true,
        address: "both",
        method: "command",
        command: "hermes mcp add {name} --url {mcpUrl} --auth oauth",
        docs: "https://hermesagent.com/docs/user-guide/features/mcp",
        checked: "2026-12-23",
        rank: 13,
      },
      detect: {
        bins: ["hermes"],
        homePaths: [".hermes"],
      },
      accepts: ["work-folder"],
      run: {
        output: "text",
        verdict: "worker-result-line",
      },
      launch: {
        program: "hermes",
      },
      reopen: {
        idPattern: "^[0-9]{8}_[0-9]{6}_(?:[0-9a-f]{6}|[0-9a-f]{8})$",
        args: ["--resume", "{id}"],
      },
      doors: ["pod"],
    },
  },
  {
    slug: "opencode",
    name: "OpenCode",
    spec: {
      harness: "opencode",
      worker: false,
      tried: false,
      practices: {
        skills: ["synap"],
      },
      mark: "opencode",
      connect: {
        needsComputer: true,
        address: "both",
        method: "command",
        command: "opencode mcp add {name} --url {mcpUrl}",
        docs: "https://opencode.ai/docs/mcp-servers/",
        checked: "2026-12-23",
        rank: 11,
      },
      detect: {
        bins: ["opencode"],
        homePaths: [".config/opencode"],
      },
      launch: {
        program: "opencode",
      },
      reopen: {
        idPattern: "^ses_[A-Za-z0-9]+$",
        args: ["--session", "{id}"],
      },
      doors: ["pod"],
    },
  },
  {
    slug: "openwebui",
    name: "Open WebUI",
    spec: {
      harness: "openwebui",
      worker: false,
      tried: false,
      practices: {
        skills: ["synap"],
      },
      mark: "openwebui",
      detect: {
        bins: ["open-webui"],
      },
      doors: ["pod"],
    },
  },
  {
    slug: "proton-agent",
    name: "Proton",
    spec: {
      harness: "proton",
      worker: false,
      tried: false,
      practices: {
        skills: ["synap"],
      },
      mark: "proton",
      doors: ["pod"],
    },
  },
  {
    slug: "raycast",
    name: "Raycast",
    spec: {
      harness: "raycast",
      worker: false,
      tried: false,
      practices: {
        skills: ["synap"],
      },
      mark: "raycast",
      connect: {
        needsComputer: true,
        address: "both",
        method: "steps",
        steps: [
          "Open the Install MCP Server command.",
          "Give it a name and set Transport to HTTP.",
          "Enter {mcpUrl} as the URL.",
          "Press Install MCP Server, then Sign In when Raycast asks.",
        ],
        docs: "https://manual.raycast.com/ai/model-context-protocol",
        checked: "2026-12-23",
        rank: 6,
      },
      doors: ["pod"],
    },
  },
  {
    slug: "vscode",
    name: "VS Code",
    spec: {
      harness: "vscode",
      worker: false,
      tried: false,
      practices: {
        skills: ["synap"],
      },
      mark: "vscode",
      connect: {
        needsComputer: true,
        address: "pod",
        method: "command",
        command:
          'code --add-mcp \'{"name":"{name}","type":"http","url":"{mcpUrl}"}\'',
        docs: "https://code.visualstudio.com/docs/agents/reference/mcp-configuration",
        checked: "2026-12-23",
        rank: 7,
      },
      detect: {
        bins: ["code"],
      },
      doors: ["pod"],
    },
  },
  {
    slug: "windsurf",
    name: "Windsurf",
    spec: {
      harness: "windsurf",
      worker: false,
      tried: false,
      practices: {
        skills: ["synap"],
      },
      mark: "windsurf",
      connect: {
        needsComputer: true,
        address: "pod",
        method: "cli",
        checked: "2026-12-23",
        rank: 8,
      },
      detect: {
        bins: ["devin-desktop"],
        homePaths: ["Library/Application Support/Devin", ".codeium/windsurf"],
      },
      doors: ["pod"],
    },
  },
  {
    slug: "zed",
    name: "Zed",
    spec: {
      harness: "zed",
      worker: false,
      tried: false,
      practices: {
        skills: ["synap"],
      },
      mark: "zed",
      connect: {
        needsComputer: true,
        address: "both",
        method: "steps",
        steps: [
          "Open your Zed settings file.",
          'Under context_servers add an entry named {name} with "url": "{mcpUrl}".',
          "Leave out any Authorization header, and Zed prompts you to sign in with OAuth.",
        ],
        docs: "https://zed.dev/docs/ai/mcp",
        checked: "2026-12-23",
        rank: 10,
      },
      detect: {
        bins: ["zed", "zeditor"],
        homePaths: [".config/zed"],
      },
      doors: ["pod"],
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
