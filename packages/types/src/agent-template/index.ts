/**
 * Agent TEMPLATES: ONE schema for the catalog kind `agent` (founder decisions
 * D8-D10, 7b883ca4, a47cab7b, 99fec634). An agent template is ONE AI program
 * a person connects (Claude Code, Codex, Hermes, Cursor…). The catalog
 * authors it in `synap-app/packages/workspace-templates/agents/*.agent.yaml`
 * and publishes it as CP category `agent`, the program under
 * `definition.agent`. The pod installs it into `agent_templates` (one column
 * per field) and serves it to a computer (`GET /api/hub/agent-templates`).
 *
 * This leaf owns the rule. It is the catalog's `schema/agent.ts` as it stands,
 * plus the fields a computer needs to run the program without a copy of its
 * own:
 *
 *   accepts         the work it takes: code | work-folder (`WORK_PROTOCOLS`;
 *                   a playbook run over pod data IS a work-folder run)
 *   run             how a run of its wake is read: `output` (stream-json |
 *                   text), `verdict` (worker-result-line | exit-code), and the
 *                   argument lists added for a session id, a resume and an MCP
 *                   config ({sessionId}, {resumeId}, {mcpConfig})
 *   requires.login  the command that says it is signed in (exit `okExit`)
 *   timeoutSeconds  how long one run may last
 *   launch          how a person starts a NEW conversation: program + model flag
 *   reopen          how a conversation is reopened: the id pattern + args ({id})
 *   doors           how it reaches the pod: account | pod
 *   home            the variable that gives each agent its own program home
 *                   (CLAUDE_CONFIG_DIR, CODEX_HOME), where `mcp.config` may
 *                   live (`{agentHome}/…`)
 *
 * Every command is DATA (a bare program and an argv list), never a shell line.
 * A catalog row is data from outside the pod, so the pod reads it with this
 * schema before it stores it (`parseAgentTemplateSpec`).
 *
 * Pure (zod only, plus Web Crypto in `templateRunHash`): no database, no
 * Node API.
 */

import { z } from "zod";
import {
  MCP_TOOL_GROUP_NAMES,
  MCP_TOOL_PROFILES,
  type McpToolGroupName,
  type McpToolProfile,
} from "../agents/tool-surface.js";
import { HARNESS_DOORS, type HarnessDoor } from "../agents/harnesses.js";
import { WORK_PROTOCOLS } from "../agents/work-protocol.js";
import { stableStringify } from "../storybook/hash.js";

/** Kebab-case, as `users.agent_type` is stored. */
export const AGENT_SLUG = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
/** A bare program name: no path separator, no whitespace. */
export const BARE_PROGRAM = /^[^/\\\s]+$/;
/** A `{placeholder}` in an argument. */
export const WAKE_PLACEHOLDER = /\{([^{}]*)\}/g;
export const WAKE_PARAM_TYPES = ["text", "model", "path"] as const;
/**
 * The file formats an `mcp.config` is written in. THE list: synap-cli
 * (`template-mcp.ts`) and the catalog (`workspace-templates/schema/agent.ts`)
 * import it, never redeclare it (`mcp-one-list.tripwire.test.ts`).
 */
export const MCP_CONFIG_FORMATS = ["yaml", "json", "toml"] as const;
/**
 * The shape of the pod's server entry, one word per shape a real program
 * reads (finding 6051affe). THE list, like {@link MCP_CONFIG_FORMATS}:
 *
 *   url-headers       { url, headers }: Hermes (`~/.hermes/config.yaml`).
 *   http-url-headers  { type: "http", url, headers }: Claude Code; an entry
 *                     with a url and no type is read as a stdio server and
 *                     skipped (code.claude.com/docs/en/mcp).
 *   url-http-headers  { url, http_headers }: Codex, the key written in the
 *                     file (`[mcp_servers.<name>]`, config.toml).
 *   url-env-headers   { url, bearer_token_env_var, env_http_headers }: Codex,
 *                     the key and the run headers read from the environment
 *                     the run is started with, never written in the file.
 */
export const MCP_ENTRY_SHAPES = [
  "url-headers",
  "http-url-headers",
  "url-http-headers",
  "url-env-headers",
] as const;
export type McpConfigFormat = (typeof MCP_CONFIG_FORMATS)[number];
export type McpEntryShape = (typeof MCP_ENTRY_SHAPES)[number];
/**
 * How an `mcp.config` names the agent's own program home (`home`): the
 * folder a computer keeps for ONE agent of this program, so the agent's key
 * never lands in the person's own config of the same program.
 */
export const AGENT_HOME_PREFIX = "{agentHome}/";
/**
 * The variables a template may name as its program's home (`home.env`), one
 * per program whose home moves with a variable: Claude Code
 * (`CLAUDE_CONFIG_DIR`, code.claude.com/docs/en/env-vars) and Codex
 * (`CODEX_HOME`, learn.chatgpt.com/docs/config-file/config-advanced). A
 * computer sets it on every command it runs for the agent, so any other name
 * is refused: a catalog row must never get to set `PATH`, `HOME`,
 * `NODE_OPTIONS`, a loader variable (`LD_*`, `DYLD_*`) or a variable the
 * worker sets itself. THE list: the catalog and synap-cli import it.
 */
export const AGENT_HOME_VARIABLES = [
  "CLAUDE_CONFIG_DIR",
  "CODEX_HOME",
] as const;
export type AgentHomeVariable = (typeof AGENT_HOME_VARIABLES)[number];
/**
 * The environment variables a `url-env-headers` entry names, ONE constant
 * (synap-cli imports it; `mcp-one-list.tripwire.test.ts` holds it to this
 * leaf). The file carries only these names, never a secret: `key` is its
 * `bearer_token_env_var`, and `headers` its `env_http_headers` (header name →
 * the variable its value is read from). The computer sets `key` on every
 * command it runs for the agent (wake, launch, reopen), and the run's three
 * when there is a run: the session it works (`X-Synap-Session`, 0497), its
 * process identity (`X-Synap-Process`) and the runner's stamp
 * (`X-Synap-Runner`, `synap-worker/<version>`).
 */
export const MCP_ENV_VARIABLES = {
  key: "SYNAP_MCP_KEY",
  headers: {
    "X-Synap-Session": "SYNAP_MCP_SESSION",
    "X-Synap-Process": "SYNAP_MCP_PROCESS",
    "X-Synap-Runner": "SYNAP_MCP_RUNNER",
  },
} as const;
/**
 * The rest of a path after its home (`~/`, `{agentHome}/`) that is itself
 * absolute: a leading `/` or `\`, or a drive letter (`C:`). A computer that
 * joins it to the home would leave the home.
 */
export const ABSOLUTE_REMAINDER = /^(?:[\\/]|[A-Za-z]:)/;
/** An environment variable name (`CLAUDE_CONFIG_DIR`, `CODEX_HOME`). */
export const ENV_VAR_NAME = /^[A-Z_][A-Z0-9_]*$/;
/** A dot path of map keys (`mcp_servers`, `mcp.servers`). */
export const MCP_KEY_PATH = /^[A-Za-z0-9_-]+(\.[A-Za-z0-9_-]+)*$/;
/**
 * The work a program takes (decision a47cab7b): the work protocols, one list
 * (`agents/work-protocol.ts`). "playbook" was a second name for `work-folder`
 * (the worker runs every playbook run over pod data in a work folder), so it
 * is not a value of its own.
 */
export const AGENT_ACCEPTS = WORK_PROTOCOLS;

/**
 * How the POD reads an `accepts` it already holds (a stored `agent_templates`
 * row, a catalog definition being installed): "playbook", the earlier name of
 * `work-folder` (decision 89041626), is read as `work-folder`, deduped, so a
 * row stored before the rename neither fails every later update of its
 * template nor reads as not taking work-folder runs. The ONE place the old
 * name is mapped: {@link parseAgentTemplateSpec} and the pod's loaders of
 * installed templates call it. The catalog's own validation
 * ({@link agentSpecSchema}) stays strict: a new definition writes
 * `work-folder`. Anything that is not a list is returned as it is.
 */
export function readAgentAccepts<T>(raw: T): T {
  if (!Array.isArray(raw)) return raw;
  return [
    ...new Set(raw.map((v) => (v === "playbook" ? "work-folder" : v))),
  ] as T;
}
/** What a run of its wake prints. */
export const AGENT_RUN_OUTPUTS = ["stream-json", "text"] as const;
/**
 * WHERE a run's verdict is read from: its `WORKER-RESULT:` line, or its exit
 * code. Not the verdict itself (`RUN_VERDICTS`, done | blocked | failed).
 */
export const AGENT_RUN_VERDICT_SOURCES = [
  "worker-result-line",
  "exit-code",
] as const;
/** The one placeholder each `run` argument list may hold. */
export const RUN_ARG_PLACEHOLDERS = {
  sessionArgs: "sessionId",
  resumeArgs: "resumeId",
  mcpArgs: "mcpConfig",
} as const;
/** The one placeholder `reopen.args` may hold: the conversation id. */
export const REOPEN_PLACEHOLDER = "id";

/** The names the pod's earlier reader exported (kept for its importers). */
export const AGENT_TEMPLATE_SLUG = AGENT_SLUG;
export const AGENT_WAKE_PARAM_TYPES = WAKE_PARAM_TYPES;
export type AgentWakeParamType = (typeof WAKE_PARAM_TYPES)[number];
export type AgentAccept = (typeof AGENT_ACCEPTS)[number];
export type AgentRunOutput = (typeof AGENT_RUN_OUTPUTS)[number];
export type AgentRunVerdictSource = (typeof AGENT_RUN_VERDICT_SOURCES)[number];

const kebab = (what: string) =>
  z
    .string()
    .regex(
      AGENT_SLUG,
      `${what} must be a kebab-case slug (the agent_type spelling)`
    );
const bareProgram = z
  .string()
  .min(1)
  .regex(
    BARE_PROGRAM,
    "a program is a bare program name found on PATH: no path separator, no whitespace"
  );
const oneOf = (field: string, values: readonly string[]) =>
  `${field} is one of ${values.join(", ")}`;

/** Every `{name}` in `args` that `allowed` does not hold, with its index. */
function strayPlaceholders(
  args: readonly string[],
  allowed: (name: string) => boolean
): Array<{ index: number; name: string }> {
  const out: Array<{ index: number; name: string }> = [];
  args.forEach((arg, index) => {
    for (const m of arg.matchAll(WAKE_PLACEHOLDER)) {
      if (!allowed(m[1]!)) out.push({ index, name: m[1]! });
    }
  });
  return out;
}

export const agentWakeSchema = z
  .object({
    program: bareProgram,
    args: z.array(z.string()),
    params: z
      .record(
        z
          .string()
          .regex(/^[a-zA-Z][a-zA-Z0-9_]*$/, "a param name is an identifier"),
        z
          .object({
            type: z.enum(WAKE_PARAM_TYPES, {
              message: oneOf("a param type", WAKE_PARAM_TYPES),
            }),
            required: z.boolean().optional(),
          })
          .strict()
      )
      .optional(),
    env: z
      .object({
        strip: z
          .array(z.string().regex(ENV_VAR_NAME, "an environment variable name"))
          .optional(),
      })
      .strict()
      .optional(),
  })
  .strict()
  .superRefine((wake, ctx) => {
    const declared = new Set(Object.keys(wake.params ?? {}));
    for (const { index, name } of strayPlaceholders(wake.args, (n) =>
      declared.has(n)
    ))
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["args", index],
        message: `placeholder {${name}} is not declared in wake.params`,
      });
  });
export type AgentTemplateWake = z.infer<typeof agentWakeSchema>;

/**
 * `wake` as the spec reads it: a value that is not an object (a shell line)
 * is refused with its own sentence before the block is read. Not a param
 * message on the object: zod 4 would put it on every issue inside (an
 * unknown key too), zod 3 on the type only; this says the same on both.
 */
const agentWakeField = z
  .unknown()
  .superRefine((v, ctx) => {
    if (typeof v !== "object" || v === null || Array.isArray(v))
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "wake is data ({ program, args, params }), never a shell line",
      });
  })
  .pipe(agentWakeSchema);

export const agentMcpSchema = z
  .object({
    config: z
      .string()
      .refine(
        (p) =>
          ["~/", AGENT_HOME_PREFIX].some(
            (root) => p.startsWith(root) && p.length > root.length
          ),
        `config is a file under the person's home (~/) or the agent's own program home (${AGENT_HOME_PREFIX})`
      )
      .refine(
        (p) => !p.split(/[\\/]/).includes(".."),
        "config stays under its home, without .."
      )
      .refine(
        (p) =>
          !["~/", AGENT_HOME_PREFIX].some(
            (root) =>
              p.startsWith(root) &&
              ABSOLUTE_REMAINDER.test(p.slice(root.length))
          ),
        "config stays under its home: the rest after it is not an absolute path"
      ),
    format: z.enum(MCP_CONFIG_FORMATS, {
      message: oneOf("mcp.format", MCP_CONFIG_FORMATS),
    }),
    key: z
      .string()
      .regex(
        MCP_KEY_PATH,
        "key is a dot path of map keys (mcp_servers, mcp.servers)"
      ),
    entry: z
      .enum(MCP_ENTRY_SHAPES, { message: oneOf("mcp.entry", MCP_ENTRY_SHAPES) })
      .optional(),
  })
  .strict();
export type AgentTemplateMcp = z.infer<typeof agentMcpSchema>;

/**
 * The program's home variable (`home`): the environment variable that moves
 * where the program keeps its config, sign-in and MCP servers
 * (`CLAUDE_CONFIG_DIR`, `CODEX_HOME`). A computer sets it to the agent's own
 * folder for every command it runs for that agent (wake, sign-in check,
 * launch), and `mcp.config` may live there (`{agentHome}/…`). Absent = the
 * program runs in the person's own home. Only a name of
 * {@link AGENT_HOME_VARIABLES}.
 */
export const agentHomeSchema = z
  .object({
    env: z.enum(AGENT_HOME_VARIABLES, {
      message: oneOf("home.env", AGENT_HOME_VARIABLES),
    }),
  })
  .strict();
export type AgentTemplateHome = z.infer<typeof agentHomeSchema>;

export const agentRunSchema = z
  .object({
    output: z.enum(AGENT_RUN_OUTPUTS, {
      message: oneOf("run.output", AGENT_RUN_OUTPUTS),
    }),
    verdict: z.enum(AGENT_RUN_VERDICT_SOURCES, {
      message: oneOf("run.verdict", AGENT_RUN_VERDICT_SOURCES),
    }),
    sessionArgs: z.array(z.string()).optional(),
    resumeArgs: z.array(z.string()).optional(),
    mcpArgs: z.array(z.string()).optional(),
    /**
     * Added to a run started in a folder its computer does not trust, so the
     * folder's own config (hooks, MCP servers) is not loaded (plan d8d386c6
     * item 3). Fixed arguments: no placeholder.
     */
    isolateArgs: z.array(z.string()).optional(),
  })
  .strict()
  .superRefine((run, ctx) => {
    for (const { index, name } of strayPlaceholders(
      run.isolateArgs ?? [],
      () => false
    ))
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["isolateArgs", index],
        message: `run.isolateArgs are fixed arguments: placeholder {${name}} has nothing to fill it`,
      });
    for (const key of Object.keys(RUN_ARG_PLACEHOLDERS) as Array<
      keyof typeof RUN_ARG_PLACEHOLDERS
    >) {
      const own = RUN_ARG_PLACEHOLDERS[key];
      for (const { index, name } of strayPlaceholders(
        run[key] ?? [],
        (n) => n === own
      ))
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: [key, index],
          message: `run.${key} fills only {${own}}: placeholder {${name}} is not one`,
        });
    }
  });
export type AgentTemplateRun = z.infer<typeof agentRunSchema>;

export const agentRequiresSchema = z
  .object({
    login: z
      .object({
        program: bareProgram,
        args: z.array(z.string()),
        okExit: z.number().int().min(0).max(255),
      })
      .strict()
      .optional(),
  })
  .strict()
  .superRefine((req, ctx) => {
    for (const { index, name } of strayPlaceholders(
      req.login?.args ?? [],
      () => false
    ))
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["login", "args", index],
        message: `a login check is a fixed command: placeholder {${name}} has nothing to fill it`,
      });
  });
export type AgentTemplateRequires = z.infer<typeof agentRequiresSchema>;

export const agentLaunchSchema = z
  .object({
    program: bareProgram,
    modelFlag: z
      .string()
      .regex(/^--?[A-Za-z0-9][A-Za-z0-9-]*$/, "modelFlag is one flag (--model)")
      .optional(),
  })
  .strict();
export type AgentTemplateLaunch = z.infer<typeof agentLaunchSchema>;

export const agentReopenSchema = z
  .object({
    idPattern: z
      .string()
      .min(1)
      .superRefine((source, ctx) => {
        try {
          new RegExp(source);
        } catch (err) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            message: `idPattern is not a valid regex: ${(err as Error).message}`,
          });
        }
      }),
    args: z.array(z.string()),
  })
  .strict()
  .superRefine((reopen, ctx) => {
    for (const { index, name } of strayPlaceholders(
      reopen.args,
      (n) => n === REOPEN_PLACEHOLDER
    ))
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["args", index],
        message: `reopen.args fills only {${REOPEN_PLACEHOLDER}}: placeholder {${name}} is not one`,
      });
  });
export type AgentTemplateReopen = z.infer<typeof agentReopenSchema>;

/** Where a person's AI app reaches Synap from (`connect.address`). */
export const CONNECT_ADDRESSES = ["managed", "pod", "both"] as const;
/** What a person is shown to connect (`connect.method`). */
export const CONNECT_METHODS = ["deeplink", "command", "steps", "cli"] as const;
/**
 * Schemes a deeplink may never use: each can run script or read a local file
 * when opened. An app's own scheme (`cursor:`, `vscode:`, `goose:`) is fine.
 * The pod-admin grid checks the same list again before it opens a link.
 */
export const BLOCKED_DEEPLINK_SCHEMES = [
  "javascript:",
  "data:",
  "vbscript:",
  "file:",
  "blob:",
] as const;
/** The placeholders copy text may hold (`{configBase64}` in a deeplink only). */
export const CONNECT_PLACEHOLDERS = ["mcpUrl", "name"] as const;
export const CONNECT_DEEPLINK_PLACEHOLDERS = [
  ...CONNECT_PLACEHOLDERS,
  "configBase64",
] as const;
export type ConnectAddress = (typeof CONNECT_ADDRESSES)[number];
export type ConnectMethod = (typeof CONNECT_METHODS)[number];

/** The ISO date a method was last checked (`YYYY-MM-DD`, a real day). */
const checkedDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "checked is an ISO date (YYYY-MM-DD)")
  .refine((d) => {
    const at = Date.parse(`${d}T00:00:00Z`);
    return !Number.isNaN(at) && new Date(at).toISOString().startsWith(d);
  }, "checked is a real calendar day");
const copyText = z.string().min(1);

/**
 * How a person connects this agent to Synap: COPY TEXT shown to a person
 * (`resolveConnect` turns it into what they see). The pod stores and serves
 * it and NEVER executes it: `deeplink` is a link the person opens, `command`
 * a line they paste, `steps` sentences they read. Hence the closed
 * placeholder list ({@link CONNECT_PLACEHOLDERS}, plus `{configBase64}` in a
 * deeplink) and `docs` as an https link only.
 *
 *   needsComputer  true = a computer app or CLI; false = a web or phone app
 *   address        managed = the control plane connector (OAuth, nothing
 *                  secret); pod = the pod's own /mcp (needs a key)
 *   method         which ONE of deeplink | command | steps it comes with;
 *                  `cli` carries none: the person runs the Synap CLI
 *   checked        when the method was last checked against the agent's docs
 *   rank           lower comes first on the grid; none = after the ranked
 */
export const agentConnectSchema = z
  .object({
    needsComputer: z.boolean(),
    address: z.enum(CONNECT_ADDRESSES, {
      message: oneOf("connect.address", CONNECT_ADDRESSES),
    }),
    method: z.enum(CONNECT_METHODS, {
      message: oneOf("connect.method", CONNECT_METHODS),
    }),
    deeplink: copyText.optional(),
    command: copyText.optional(),
    steps: z.array(copyText).min(2).max(6).optional(),
    docs: z
      .string()
      .refine((u) => {
        try {
          return new URL(u).protocol === "https:";
        } catch {
          return false;
        }
      }, "docs is an https URL")
      .optional(),
    checked: checkedDate,
    rank: z.number().int().min(1).optional(),
  })
  .strict()
  .superRefine((connect, ctx) => {
    if (connect.deeplink !== undefined) {
      const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(connect.deeplink)?.[0];
      if (
        scheme === undefined ||
        (BLOCKED_DEEPLINK_SCHEMES as readonly string[]).includes(
          scheme.toLowerCase()
        )
      )
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["deeplink"],
          message:
            "deeplink must start with an app or https scheme, never javascript:, data:, vbscript:, file: or blob:",
        });
    }
    for (const field of ["deeplink", "command", "steps"] as const) {
      const given = connect[field] !== undefined;
      if (connect.method === field && !given)
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: [field],
          message: `method ${field} needs ${field}`,
        });
      if (connect.method !== field && given)
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: [field],
          message: `${field} is for method ${field} only (method is ${connect.method})`,
        });
    }
    const texts: Array<[string, string[], readonly string[]]> = [
      [
        "deeplink",
        connect.deeplink === undefined ? [] : [connect.deeplink],
        CONNECT_DEEPLINK_PLACEHOLDERS,
      ],
      [
        "command",
        connect.command === undefined ? [] : [connect.command],
        CONNECT_PLACEHOLDERS,
      ],
      ["steps", connect.steps ?? [], CONNECT_PLACEHOLDERS],
    ];
    for (const [field, strings, allowed] of texts)
      for (const { index, name } of strayPlaceholders(strings, (n) =>
        allowed.includes(n)
      ))
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: field === "steps" ? [field, index] : [field],
          message: `connect.${field} fills only ${allowed.map((a) => `{${a}}`).join(", ")}: placeholder {${name}} is not one`,
        });
    if (connect.method === "cli" && connect.address === "managed")
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["method"],
        message:
          "method cli runs the Synap CLI against the pod: address is pod or both",
      });
  });
export type AgentTemplateConnect = z.infer<typeof agentConnectSchema>;

/** The fields of `definition.agent`, one entry each. */
const agentSpecShape = {
  harness: kebab("harness"),
  aliases: z.array(kebab("an alias")).optional(),
  worker: z.boolean(),
  tried: z.boolean(),
  detect: z
    .object({
      bins: z.array(bareProgram).optional(),
      homePaths: z
        .array(
          z
            .string()
            .min(1)
            .refine(
              (p) => !p.startsWith("/") && !p.split(/[\\/]/).includes(".."),
              "a home path is relative to $HOME, without .."
            )
        )
        .optional(),
    })
    .strict()
    .optional(),
  /**
   * The catalog tool package (a capability that runs on a computer) that
   * installs this program, by slug; absent = the person gets it from its maker.
   */
  installPackage: kebab("installPackage").optional(),
  wake: agentWakeField.optional(),
  practices: z
    .object({ skills: z.array(z.string().min(1)) })
    .strict()
    .optional(),
  mcp: agentMcpSchema.optional(),
  home: agentHomeSchema.optional(),
  toolProfile: z
    .enum(MCP_TOOL_PROFILES, {
      message: oneOf("toolProfile", MCP_TOOL_PROFILES),
    })
    .optional(),
  toolGroups: z
    .array(
      z.enum(MCP_TOOL_GROUP_NAMES, {
        message: `toolGroups are tool group names (${MCP_TOOL_GROUP_NAMES.join(", ")})`,
      })
    )
    .optional(),
  accepts: z
    .array(z.enum(AGENT_ACCEPTS, { message: oneOf("accepts", AGENT_ACCEPTS) }))
    .optional(),
  run: agentRunSchema.optional(),
  requires: agentRequiresSchema.optional(),
  timeoutSeconds: z.number().int().positive().optional(),
  launch: agentLaunchSchema.optional(),
  reopen: agentReopenSchema.optional(),
  doors: z
    .array(z.enum(HARNESS_DOORS, { message: oneOf("doors", HARNESS_DOORS) }))
    .min(1)
    .optional(),
  /**
   * The service-marks id of its logo (`@synap-core/types/service-marks`);
   * absent = the template's slug. A name only: an id this pod's marks do not
   * know yet draws the neutral mark, it never refuses the template.
   */
  mark: kebab("mark").optional(),
  connect: agentConnectSchema.optional(),
};
/** Every top-level key `definition.agent` may carry, in schema order. */
export const AGENT_SPEC_KEYS = Object.keys(agentSpecShape) as Array<
  keyof typeof agentSpecShape
>;

/**
 * THE rule, strict at every level: what the catalog validates before it
 * publishes. The pod reads with {@link parseAgentTemplateSpec}, which drops
 * an unknown TOP-level key first (forward compatibility, see there).
 */
export const agentSpecSchema = z
  .object(agentSpecShape)
  .strict()
  .superRefine((spec, ctx) => {
    if (spec.worker && !spec.wake)
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["wake"],
        message: "a worker (worker: true) needs a wake",
      });
    if (!spec.worker && spec.wake)
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["wake"],
        message: "wake is for a worker only (worker: false here)",
      });
    if (spec.run && !spec.wake)
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["run"],
        message: "run says how a wake runs: it needs a wake",
      });
    if (spec.mcp?.config.startsWith(AGENT_HOME_PREFIX) && !spec.home)
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["mcp", "config"],
        message: `config under ${AGENT_HOME_PREFIX} needs home: the variable that sets the agent's program home`,
      });
    // With its own home, the agent's server goes there: never in the
    // person's own config of the same program (the agent's key would land
    // beside the person's).
    if (spec.home && spec.mcp?.config.startsWith("~/"))
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["mcp", "config"],
        message: `with home, config is under ${AGENT_HOME_PREFIX}: never a file of the person's own home (~/)`,
      });
    if (spec.reopen && !spec.launch)
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["reopen"],
        message: "reopen runs the launch program: it needs a launch",
      });
    if ((spec.toolGroups ?? []).length > 0 && spec.toolProfile !== "entry")
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["toolGroups"],
        message:
          "toolGroups unlock groups on an entry key: they need toolProfile: entry",
      });
    if ((spec.aliases ?? []).includes(spec.harness))
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["aliases"],
        message: "an alias repeats the harness",
      });
  });
/** `definition.agent` as the catalog publishes it. */
export type AgentSpec = z.infer<typeof agentSpecSchema>;
export type AgentTemplateDetect = NonNullable<AgentSpec["detect"]>;

/**
 * `definition.agent` as the pod stores it (`agent_templates`, one column per
 * field): an absent field is `null` (or `[]` for a list the pod always
 * reads as one).
 */
export interface AgentTemplateSpec {
  /** = `users.agent_type` of this program's agents (the join key). */
  harness: string;
  /** Other `agent_type` spellings that clearly mean this program. */
  aliases: string[];
  /** Can it run handed work headless (be a worker). */
  worker: boolean;
  /** false = its wake was never run on a real computer (a stub). */
  tried: boolean;
  detect: AgentTemplateDetect | null;
  /** The tool package that installs the program; null = none. */
  installPackage: string | null;
  wake: AgentTemplateWake | null;
  /** Base practices: the skill slugs its agents get. */
  practices: { skills: string[] };
  /** Where its program reads its MCP servers. */
  mcp: AgentTemplateMcp | null;
  /** The variable that gives each agent its own program home; null = none. */
  home: AgentTemplateHome | null;
  /** The MCP tool surface its agents' FIRST key lists; null = entry. */
  toolProfile: McpToolProfile | null;
  /** Groups unlocked on that first key from the start; only with `entry`. */
  toolGroups: McpToolGroupName[];
  /** The work it takes; null = not declared. */
  accepts: AgentAccept[] | null;
  run: AgentTemplateRun | null;
  requires: AgentTemplateRequires | null;
  timeoutSeconds: number | null;
  launch: AgentTemplateLaunch | null;
  reopen: AgentTemplateReopen | null;
  /** How it reaches the pod; null = not declared. */
  doors: HarnessDoor[] | null;
  /** The service-marks id of its logo; null = its slug. */
  mark: string | null;
  /** How a person connects it (copy text, never run); null = not declared. */
  connect: AgentTemplateConnect | null;
}

export type AgentTemplateParse =
  | {
      ok: true;
      spec: AgentTemplateSpec;
      /** Top-level keys this schema does not know, dropped (sorted). */
      ignoredKeys: string[];
    }
  | { ok: false; reason: string };

/**
 * The POD's reading of `definition.agent`: {@link agentSpecSchema} after an
 * unknown TOP-level key is dropped and named in `ignoredKeys`. A catalog
 * push publishes at once while pods update later, so the first field a newer
 * catalog adds must not make an older pod refuse every official template;
 * the catalog's own validation stays strict (`agentSpecSchema`), and a key
 * inside a known block (`wake`, `run`…) is still refused; `accepts` is read
 * through {@link readAgentAccepts} ("playbook" is `work-folder`). Refuses, with one
 * sentence (the first problem, its field named), anything the pod would have
 * to guess about; returns the stored shape otherwise.
 */
export function parseAgentTemplateSpec(raw: unknown): AgentTemplateParse {
  const known = new Set<string>(AGENT_SPEC_KEYS);
  const ignoredKeys: string[] = [];
  let input = raw;
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    const kept: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(raw)) {
      if (known.has(k)) kept[k] = k === "accepts" ? readAgentAccepts(v) : v;
      else ignoredKeys.push(k);
    }
    input = kept;
  }
  const parsed = agentSpecSchema.safeParse(input);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const where = issue?.path.length ? `${issue.path.join(".")}: ` : "";
    return {
      ok: false,
      reason: issue
        ? `${where}${issue.message}`
        : "an agent template is an object",
    };
  }
  const s = parsed.data;
  return {
    ok: true,
    ignoredKeys: ignoredKeys.sort(),
    spec: {
      harness: s.harness,
      aliases: [...(s.aliases ?? [])],
      worker: s.worker,
      tried: s.tried,
      detect: s.detect ?? null,
      installPackage: s.installPackage ?? null,
      wake: s.wake ?? null,
      practices: { skills: [...(s.practices?.skills ?? [])] },
      mcp: s.mcp ?? null,
      home: s.home ?? null,
      toolProfile: s.toolProfile ?? null,
      toolGroups: [...new Set(s.toolGroups ?? [])],
      accepts: s.accepts ? [...new Set(s.accepts)] : null,
      run: s.run ?? null,
      requires: s.requires ?? null,
      timeoutSeconds: s.timeoutSeconds ?? null,
      launch: s.launch ?? null,
      reopen: s.reopen ?? null,
      doors: s.doors ? [...new Set(s.doors)] : null,
      mark: s.mark ?? null,
      connect: s.connect ?? null,
    },
  };
}

/**
 * The mark of what a computer runs for a template: hex SHA-256 over its
 * `wake` and `run`, keys sorted (`stableStringify`), absent = null, and its
 * `home` only when it has one (a template without `home` keeps the mark it
 * had before `home` existed). "Tried" is per pod, per template, per this
 * mark (decision 99fec634): a change of any of them gives another mark, so a
 * changed template is not tried (a new home is a program run with another
 * sign-in and config).
 */
export async function templateRunHash(spec: {
  wake?: AgentTemplateWake | null;
  run?: AgentTemplateRun | null;
  home?: AgentTemplateHome | null;
}): Promise<string> {
  const text = stableStringify({
    wake: spec.wake ?? null,
    run: spec.run ?? null,
    ...(spec.home ? { home: spec.home } : {}),
  });
  const digest = await globalThis.crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(text)
  );
  return [...new Uint8Array(digest)]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

// What a person sees of `connect`, from the pod's state.
export * from "./connect.js";

// The official templates as the catalog publishes them: the harness floor's source.
export * from "./official-agents.js";
