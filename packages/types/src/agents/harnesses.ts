/**
 * The HARNESS FLOOR: every AI client a person connects, as Synap's official
 * agent templates describe it. A harness is the program that holds an
 * agent's key (Claude Code, Cursor, Raycast…): its slug is the agent's
 * `agentType`, its label is how a person calls it, and where its
 * conversations can be reopened, its reopen template lives here, and where a
 * person can start one, its launch template.
 *
 * These facts live in the agent TEMPLATES (`agent_templates`, installed from
 * the catalog: founder decision 99fec634). A reader takes them from the
 * installed templates first, field by field, and from this list second
 * ({@link resolveHarnessFacts}): it is the floor for a pod whose catalog has
 * not installed its templates yet, and for a field the catalog does not
 * publish yet. `harness-floor.test.ts` pins every row to the official yaml
 * (`../agent-template/official-agents.ts`): one row per official template,
 * its label = `meta.name`, its launch, reopen and doors = the yaml's where
 * the yaml has them. Where the yaml has none yet, the value below is the one
 * this registry always held, and that test lists each such field by name.
 * `surface` and `cliTarget` are no template field: they stay here.
 *
 * Each row says which doors the client supports (`doors`) and which `synap
 * connect` writer configures it (`cliTarget`); the CLI does not import the
 * list yet and keeps its own `TARGETS`. Raycast and Eve also keep copies (see
 * `harnesses.test.ts` for the pinned slugs). The browser reads a row's
 * `reopen.command`, and the control plane's account-door parity test parses
 * the `slug`/`doors` pairs of this list's source: keep both.
 *
 * Not the IS persona keys (orchestrator, meta… — WHICH agent answers a turn)
 * and not the browser's `CompanionMode`: those are other concepts.
 */

import type {
  AgentTemplateLaunch,
  AgentTemplateReopen,
} from "../agent-template/index.js";

/** A value the shell takes as one plain word; anything else is quoted. */
const PLAIN_WORD = /^[A-Za-z0-9._:/@=-]+$/;

/** One shell word: plain as-is, anything else single-quoted. */
export function shellWord(value: string): string {
  return PLAIN_WORD.test(value) ? value : `'${value.replace(/'/g, "'\\''")}'`;
}

/** The reopen arguments with `{id}` filled: a list, unquoted. */
export function reopenArgs(
  args: readonly string[],
  conversationId: string
): string[] {
  return args.map((a) => a.replaceAll("{id}", conversationId));
}

/**
 * The command a person runs to reopen a conversation: the launch program,
 * then the reopen arguments with `{id}` filled, each one shell word. Built
 * only from template data and a validated id, so it is safe to show and copy.
 */
export function renderReopenCommand(
  program: string,
  args: readonly string[],
  conversationId: string
): string {
  return [program, ...reopenArgs(args, conversationId)]
    .map(shellWord)
    .join(" ");
}

/**
 * A conversation id matches a reopen template's `idPattern` WHOLE, any case
 * (a template's pattern is a string: it carries no flags).
 */
export function reopenIdRegExp(idPattern: string): RegExp {
  return new RegExp(`^(?:${idPattern})$`, "i");
}

/** How a harness's conversation becomes a command a person can run. */
export interface HarnessReopen {
  /** The conversation half of a client key is `<slug>:<id>`; `id` must match. */
  idPattern: RegExp;
  /** The arguments after the launch program; `{id}` is the conversation id. */
  args: readonly string[];
  /** The shell command that reopens it, on the computer it ran on. */
  command: (conversationId: string) => string;
}

/**
 * A floor row's reopen, from the same data a template's `reopen` holds (its
 * pattern anchored, so `idPattern.source` IS the template's string).
 */
function harnessReopen(
  program: string,
  reopen: { idPattern: string; args: readonly string[] }
): HarnessReopen {
  return {
    idPattern: new RegExp(reopen.idPattern, "i"),
    args: reopen.args,
    command: (id) => renderReopenCommand(program, reopen.args, id),
  };
}

/**
 * How a person starts a NEW conversation with a harness, on the computer it
 * runs on (review M5): data only. The pod renders the command from it plus
 * validated parameters (`resolveAgentLaunch`), so no agent key ever writes a
 * command a person is told to run.
 */
export interface HarnessLaunch {
  /** The program a person runs. */
  program: string;
  /** The flag that picks the model, when the harness has one. */
  modelFlag?: string;
}

/**
 * How a client reaches the pod (plan "one way to connect an AI to Synap", A):
 * - `account`: the remote MCP server of the Synap account (`mcp.synap.live`),
 *   which the client signs in to itself with OAuth. Nothing holds a key.
 * - `pod`: a pod key the CLI writes into the client's config file.
 */
export const HARNESS_DOORS = ["account", "pod"] as const;
export type HarnessDoor = (typeof HARNESS_DOORS)[number];

export interface AgentHarness {
  /** The agent's `agentType`. */
  slug: string;
  /** How a person calls it; the service registry names it the same. */
  label: string;
  /**
   * May an AGENT key provision it without a human-owned key (`SURFACE_AGENT_TYPES`
   * in the setup door)? A surface identity: which program holds the key.
   */
  surface: boolean;
  /** Present only where a conversation can be reopened. */
  reopen?: HarnessReopen;
  /** Present only where a person starts one with a command. */
  launch?: HarnessLaunch;
  /**
   * The doors this client supports, never empty. `account` only where the
   * client is CONFIRMED to finish OAuth against a URL-only remote server.
   */
  doors: readonly [HarnessDoor, ...HarnessDoor[]];
  /**
   * The synap-cli `TARGETS` key whose writer configures this client
   * (`synap connect <cliTarget>`), unique across rows; null where the CLI
   * writes no config for it.
   */
  cliTarget: string | null;
  /**
   * A program a person writes code with: its template carries the catalog's
   * `coding` tag. Absent = not one (read it through {@link writesCode}).
   */
  coding?: true;
}

export const AGENT_HARNESSES = [
  // `doors`: `account` is set ONLY for the clients confirmed to finish OAuth
  // against a URL-only remote server (claude.ai, ChatGPT, Claude Code,
  // Cursor). Every other client is `["pod"]` until wave W5's test matrix
  // confirms it (plan f61a20a5, "Open questions"); add `account` to a row
  // only with that evidence. claude.ai has no row: it runs on no computer
  // and holds no key, and its pod identity is the account connector's agent.
  {
    slug: "claude-code",
    label: "Claude Code",
    surface: true,
    reopen: harnessReopen("claude", {
      idPattern:
        "^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$",
      args: ["--resume", "{id}"],
    }),
    launch: { program: "claude", modelFlag: "--model" },
    doors: ["account", "pod"],
    cliTarget: "claude-code",
    coding: true,
  },
  {
    slug: "claude-desktop",
    label: "Claude Desktop",
    surface: true,
    doors: ["pod"],
    cliTarget: "claude-desktop",
  },
  {
    slug: "cursor",
    label: "Cursor",
    surface: true,
    doors: ["account", "pod"],
    cliTarget: "cursor",
    coding: true,
  },
  {
    slug: "raycast",
    label: "Raycast",
    surface: true,
    doors: ["pod"],
    cliTarget: "raycast",
  },
  {
    slug: "codex",
    label: "Codex",
    surface: true,
    launch: { program: "codex", modelFlag: "--model" },
    doors: ["pod"],
    cliTarget: "codex",
    coding: true,
  },
  {
    slug: "openwebui",
    label: "Open WebUI",
    surface: true,
    doors: ["pod"],
    cliTarget: "openwebui",
  },
  // Discord and Proton hold a pod key, but no `synap connect` writer.
  {
    slug: "discord",
    label: "Discord",
    surface: true,
    doors: ["pod"],
    cliTarget: null,
  },
  {
    slug: "proton",
    label: "Proton",
    surface: true,
    doors: ["pod"],
    cliTarget: null,
  },
  {
    slug: "generic",
    label: "Generic",
    surface: true,
    doors: ["pod"],
    cliTarget: "generic",
  },
  // The other clients `synap connect` mints a key for under their own name
  // (synap-cli TARGETS, 4 Nov 2026). Without a row here the setup door
  // refused them to an agent key (SURFACE_AGENT_TYPE_REQUIRED). ChatGPT is
  // minted as `chatgpt`, never `generic`.
  {
    slug: "chatgpt",
    label: "ChatGPT",
    surface: true,
    doors: ["account", "pod"],
    cliTarget: "chatgpt",
  },
  {
    slug: "opencode",
    label: "OpenCode",
    surface: true,
    doors: ["pod"],
    cliTarget: "opencode",
    coding: true,
  },
  {
    slug: "windsurf",
    label: "Windsurf",
    surface: true,
    doors: ["pod"],
    cliTarget: "windsurf",
    coding: true,
  },
  {
    slug: "goose",
    label: "Goose",
    surface: true,
    doors: ["pod"],
    cliTarget: "goose",
  },
  {
    slug: "zed",
    label: "Zed",
    surface: true,
    doors: ["pod"],
    cliTarget: "zed",
    coding: true,
  },
  {
    slug: "vscode",
    label: "VS Code",
    surface: true,
    doors: ["pod"],
    cliTarget: "vscode",
    coding: true,
  },
  {
    slug: "grok",
    label: "Grok",
    surface: true,
    doors: ["pod"],
    cliTarget: "grok",
  },
  // Official templates with no `synap connect` TARGETS writer: `synap agents add`
  // / `synap connect` configures them from their template's `mcp` block.
  {
    slug: "hermes",
    label: "Hermes Agent",
    surface: true,
    doors: ["pod"],
    cliTarget: null,
  },
  {
    slug: "antigravity",
    label: "Antigravity",
    surface: true,
    doors: ["pod"],
    cliTarget: null,
  },
] as const satisfies readonly AgentHarness[];

export type AgentHarnessSlug = (typeof AGENT_HARNESSES)[number]["slug"];

/** The harness for an `agentType`, or null when it names none. */
export function resolveHarness(
  slug: string | null | undefined
): AgentHarness | null {
  return AGENT_HARNESSES.find((h) => h.slug === slug) ?? null;
}

/** Slugs an agent key may provision (the setup door's allowlist). */
export const SURFACE_HARNESS_SLUGS = AGENT_HARNESSES.filter(
  (h) => h.surface
).map((h) => h.slug) as unknown as readonly [
  AgentHarnessSlug,
  ...AgentHarnessSlug[],
];

/** Slugs whose conversations can be reopened. */
export const REOPENABLE_HARNESS_SLUGS = AGENT_HARNESSES.filter(
  (h) => "reopen" in h
).map((h) => h.slug) as AgentHarnessSlug[];

/** Slugs a person can start with a command. */
export const LAUNCHABLE_HARNESS_SLUGS = AGENT_HARNESSES.filter(
  (h) => "launch" in h
).map((h) => h.slug) as AgentHarnessSlug[];

/**
 * The harness facts an INSTALLED agent template carries (an `agent_templates`
 * row, as the pod's readers load it): what {@link resolveHarnessFacts} reads
 * before the floor.
 */
export interface HarnessTemplate {
  /** The template's slug: bare from Synap's catalog, `<source>/<slug>` from another. */
  slug: string;
  name: string;
  harness: string;
  aliases?: readonly string[] | null;
  launch?: AgentTemplateLaunch | null;
  reopen?: AgentTemplateReopen | null;
  doors?: readonly HarnessDoor[] | null;
}

/** What a reader knows of a harness: its template's facts over the floor's. */
export interface HarnessFacts {
  /** The harness slug (`agentType`). */
  slug: string;
  label: string;
  /** How a person starts a new conversation; null = no door. */
  launch: AgentTemplateLaunch | null;
  /** How one is reopened (with `launch.program`); null = no door. */
  reopen: AgentTemplateReopen | null;
  doors: readonly HarnessDoor[];
}

/**
 * The facts of the harness an `agentType` names: from the installed template
 * of that harness (or alias) first, field by field, and from the floor
 * (`AGENT_HARNESSES`) for a field the template leaves empty. Launch and
 * reopen are read as ONE pair (reopen runs the launch program), from the
 * template when it declares a launch. Two templates of one harness: Synap's
 * own (a bare slug, `provenanceSlug`) is read first. null = neither a
 * template nor the floor names it. Pure.
 */
export function resolveHarnessFacts(
  agentType: string | null | undefined,
  installed: readonly HarnessTemplate[] = []
): HarnessFacts | null {
  if (!agentType) return null;
  const mine = installed.filter(
    (t) => t.harness === agentType || (t.aliases ?? []).includes(agentType)
  );
  const template = mine.find((t) => !t.slug.includes("/")) ?? mine[0];
  const floor = resolveHarness(template?.harness ?? agentType);
  if (!template && !floor) return null;
  const pair = template?.launch
    ? { launch: template.launch, reopen: template.reopen ?? null }
    : {
        launch: floor?.launch ?? null,
        reopen: floor?.reopen
          ? {
              idPattern: floor.reopen.idPattern.source,
              args: [...floor.reopen.args],
            }
          : null,
      };
  return {
    slug: template?.harness ?? floor!.slug,
    label: template?.name ?? floor!.label,
    ...pair,
    doors: template?.doors?.length ? template.doors : (floor?.doors ?? ["pod"]),
  };
}

/**
 * Does the program an `agentType` names write code? Resolved as every harness
 * fact is ({@link resolveHarnessFacts}: an installed template's harness or
 * alias, then the floor). NULL = it cannot be told, which is never "no": the
 * type names no program we know (`claude-web-direct`, which any client that
 * signs in to the pod by itself is stored as), or only the `generic` bucket
 * (Codex through the Synap account).
 */
export function writesCode(
  agentType: string | null | undefined,
  installed: readonly HarnessTemplate[] = []
): boolean | null {
  const row = resolveHarness(resolveHarnessFacts(agentType, installed)?.slug);
  return !row || row.slug === "generic" ? null : row.coding === true;
}
