/**
 * Hub Protocol REST — commands (list/get + secured /commands/execute runner)
 */

import { randomUUID } from "crypto";
import { realpathSync, existsSync } from "fs";
import { resolve as resolvePath } from "path";

import { z } from "@hono/zod-openapi";
import { getConfinedWorkspace } from "../confine-workspace.js";
import { db, intelligenceCommands, asc, eq } from "@synap/database";

import { AccessContext, scopedDb } from "../../../access/index.js";
import { ErrorSchema } from "./_codecs/_openapi.js";
import {
  CommandIdParamSchema,
  ExecuteCommandRequestSchema,
  ExecuteCommandResponseSchema,
  ListCommandsQuerySchema,
  WireCommandSchema,
} from "./_codecs/command.js";
import { registerOpenApi } from "./_codecs/_register.js";
import {
  hasScope,
  logger,
  resolveActingContext,
  resolveActorId,
  type HubHono,
  httpStatusForTrpcError,
  readJsonBody,
  requireUuidParam,
} from "./_shared.js";
import { jsonGoverned } from "../proposal-response.js";
// THE scrubber for free text about to be stored or shown. Lifted out of this
// file when a second caller arrived (a failed proposal persisting its redacted
// executor error), so the two cannot drift. Widened there with the
// vendor-prefixed key and JWT shapes this copy never had.
import { redactSecrets } from "../../../utils/redact-secrets.js";
import { config } from "@synap-core/core";
import {
  commandPolicyRefusal,
  isPodShellAllowed,
  POD_SHELL_OFF_REFUSAL,
} from "@synap/governance-policy";

// ─── Rate limiter for terminal commands ─────────────────────────────────────
const _commandRateLimiter = new Map<
  string,
  { count: number; resetAt: number }
>();

function checkCommandRateLimit(workspaceId: string): boolean {
  const now = Date.now();
  const key = `cmd:${workspaceId}`;
  const entry = _commandRateLimiter.get(key);

  if (!entry || entry.resetAt < now) {
    _commandRateLimiter.set(key, { count: 1, resetAt: now + 60_000 });
    return true; // allowed
  }

  if (entry.count >= 10) {
    return false; // rate limited
  }

  entry.count++;
  return true;
}

/** Allowlisted environment variables passed to child processes */
const SAFE_ENV_VARS = [
  "PATH",
  "HOME",
  "USER",
  "SHELL",
  "LANG",
  "LC_ALL",
  "LC_CTYPE",
  "TERM",
  "TMPDIR",
  "TMP",
  "TEMP",
  // Node/NPM
  "NODE_ENV",
  "NODE_PATH",
  "NPM_CONFIG_PREFIX",
  // Common dev tools
  "EDITOR",
  "VISUAL",
  "PAGER",
  // Git
  "GIT_AUTHOR_NAME",
  "GIT_AUTHOR_EMAIL",
  "GIT_COMMITTER_NAME",
  "GIT_COMMITTER_EMAIL",
];

/**
 * Build a sanitized environment for child process execution.
 */
function buildSafeEnv(): Record<string, string> {
  const env: Record<string, string> = { TERM: "dumb" };
  for (const key of SAFE_ENV_VARS) {
    if (process.env[key]) {
      env[key] = process.env[key]!;
    }
  }
  return env;
}

/**
 * Validate and resolve workingDir to prevent path traversal.
 */
function validateWorkingDir(requestedDir: string | undefined): {
  dir: string;
  error?: string;
} {
  if (!requestedDir) {
    return { dir: process.cwd() };
  }

  // Resolve to absolute path (handles ../ etc.)
  const resolved = resolvePath(requestedDir);

  // Check the directory exists
  if (!existsSync(resolved)) {
    return {
      dir: "",
      error: `Working directory does not exist: ${requestedDir}`,
    };
  }

  // Resolve symlinks to real path
  let realPath: string;
  try {
    realPath = realpathSync(resolved);
  } catch {
    return {
      dir: "",
      error: `Cannot resolve working directory: ${requestedDir}`,
    };
  }

  // Block access to sensitive system directories
  const BLOCKED_DIRS = [
    "/etc",
    "/var",
    "/usr",
    "/bin",
    "/sbin",
    "/boot",
    "/sys",
    "/proc",
    "/dev",
    "/root",
  ];
  for (const blocked of BLOCKED_DIRS) {
    if (realPath === blocked || realPath.startsWith(blocked + "/")) {
      return { dir: "", error: `Access to ${blocked} is not allowed` };
    }
  }

  return { dir: realPath };
}

export function registerCommandsRoutes(app: HubHono): void {
  // ── OpenAPI metadata ─────────────────────────────────────────────────────
  registerOpenApi(app, {
    method: "get",
    path: "/commands",
    tags: ["Commands"],
    summary: "List commands available to the user",
    request: {
      query: ListCommandsQuerySchema,
    },
    responses: {
      200: { description: "Commands", schema: z.array(WireCommandSchema) },
      403: { description: "Forbidden", schema: ErrorSchema },
      500: { description: "Internal error", schema: ErrorSchema },
    },
  });

  registerOpenApi(app, {
    method: "get",
    path: "/commands/{id}",
    tags: ["Commands"],
    summary: "Get a single command",
    request: {
      params: CommandIdParamSchema,
    },
    responses: {
      200: { description: "Command", schema: WireCommandSchema },
      403: { description: "Forbidden", schema: ErrorSchema },
      404: { description: "Command not found", schema: ErrorSchema },
      500: { description: "Internal error", schema: ErrorSchema },
    },
  });

  registerOpenApi(app, {
    method: "post",
    path: "/commands/execute",
    tags: ["Commands"],
    summary: "Execute a command (RBAC + proposal flow)",
    description:
      "Runs a shell-compatible command after security gating. Three terminal states: `executed`, `proposed` (awaiting approval), `denied` (blocked by policy). Rate-limited to 10/min per workspace.",
    request: {
      body: ExecuteCommandRequestSchema,
    },
    responses: {
      200: {
        description: "Execution result, proposal, or denial",
        schema: ExecuteCommandResponseSchema,
      },
      400: { description: "Bad request", schema: ErrorSchema },
      403: { description: "Forbidden", schema: ErrorSchema },
      429: { description: "Rate limit exceeded", schema: ErrorSchema },
      500: { description: "Internal error", schema: ErrorSchema },
    },
  });

  /**
   * GET /commands?workspaceId=...
   */
  app.get("/commands", async (c) => {
    if (!hasScope(c.get("scopes") as string[], "hub-protocol.read")) {
      return c.json(
        { error: "Insufficient scope: hub-protocol.read required" },
        403
      );
    }
    const workspaceId = c.req.query("workspaceId");
    const userId = c.get("userId") as string;
    try {
      // Floor through the access layer's sharedScope-aware rule (same rule the
      // tRPC surface uses): workspace-shared commands are visible to workspace
      // members; sharedScope='user' commands ONLY to their creator. The
      // workspace lens narrows within the membership floor — a supplied
      // workspaceId can only NARROW, never widen to a foreign workspace.
      const access = AccessContext.agent({ userId }).withLens(
        workspaceId ?? undefined
      );
      const commands = await scopedDb(access).findMany<
        typeof intelligenceCommands.$inferSelect
      >(intelligenceCommands, {
        orderBy: [asc(intelligenceCommands.createdAt)],
      });
      return c.json(commands);
    } catch (err) {
      logger.error({ err }, "listCommands failed");
      return c.json(
        { error: err instanceof Error ? err.message : "Unknown error" },
        httpStatusForTrpcError(err)
      );
    }
  });

  /**
   * GET /commands/:id
   */
  app.get("/commands/:id", async (c) => {
    if (!hasScope(c.get("scopes") as string[], "hub-protocol.read")) {
      return c.json(
        { error: "Insufficient scope: hub-protocol.read required" },
        403
      );
    }
    const id = requireUuidParam(c, "id");
    if (id instanceof Response) return id;
    const userId = c.get("userId") as string;
    try {
      // Floor through the sharedScope-aware rule: a workspace-shared command is
      // visible to workspace members; a sharedScope='user' command only to its
      // creator. A non-visible id resolves to undefined → 404, so an agent
      // acting for user A can't read user B's private command.
      const access = AccessContext.agent({ userId });
      const command = await scopedDb(access).findFirst<
        typeof intelligenceCommands.$inferSelect
      >(intelligenceCommands, {
        where: eq(intelligenceCommands.id, id),
      });
      if (!command) return c.json({ error: "Not found" }, 404);
      return c.json(command);
    } catch (err) {
      logger.error({ err, id }, "getCommand failed");
      return c.json(
        { error: err instanceof Error ? err.message : "Unknown error" },
        httpStatusForTrpcError(err)
      );
    }
  });

  /**
   * POST /commands/execute
   */
  app.post("/commands/execute", async (c) => {
    if (!hasScope(c.get("scopes") as string[], "hub-protocol.write")) {
      return c.json({ error: "Missing scope: hub-protocol.write" }, 403);
    }
    // THE SWITCH (audit F8): a shell in the backend container reads every
    // secret the pod holds. Off unless the operator turned it on; nothing is
    // filed, so no proposal for a command that could never run.
    if (!isPodShellAllowed(process.env, config.server.localMode === true)) {
      return c.json({ status: "denied", message: POD_SHELL_OFF_REFUSAL });
    }

    const jsonRead = await readJsonBody(c);
    if (!jsonRead.ok) return jsonRead.res;
    const body = jsonRead.body as Record<string, unknown>;

    // Rate limit: 10 commands per workspace per minute.
    // Item 3 Part 3: confine a bound service key to its workspace first, so the
    // rate-limit key and the downstream permission check both use the pinned ws.
    const clampedWorkspaceId =
      getConfinedWorkspace(c, body.workspaceId as string | undefined) ??
      undefined;
    if (clampedWorkspaceId && !checkCommandRateLimit(clampedWorkspaceId)) {
      return c.json(
        {
          error:
            "Rate limit exceeded: maximum 10 commands per minute per workspace",
          retryAfter: 60,
        },
        429
      );
    }

    const command = body.command as string;
    const workingDir = (body.workingDir as string) || undefined;
    const timeoutMs = Math.min(Number(body.timeoutMs) || 30_000, 300_000);
    const sourceMessageId = body.sourceMessageId as string | undefined;
    const reason = body.reason as string | undefined;

    if (!command) {
      return c.json({ error: "command is required" }, 400);
    }

    // SECURITY — acting identity MUST come from the verified auth context,
    // never `body.userId` directly (governed-agent-write → ungoverned-
    // operator-write IDOR). Mirrors POST /profiles / POST /property-defs.
    const acting = await resolveActingContext(c, {
      userId: body.userId as string | undefined,
      ...(clampedWorkspaceId ? { workspaceId: clampedWorkspaceId } : {}),
    });
    if (!acting.ok) return c.json({ error: acting.error }, acting.status);
    const userId = acting.userId;
    const workspaceId = acting.workspaceId ?? undefined;

    const ctxAgentUserId = c.get("agentUserId") as string | undefined;
    const resolvedAgentUserId =
      (body.agentUserId as string | undefined) ?? ctxAgentUserId;
    const actorResolution = await resolveActorId(resolvedAgentUserId, userId);
    if ("error" in actorResolution)
      return c.json({ error: actorResolution.error }, 400);
    const agentUserId = resolvedAgentUserId;

    // The one content check (shared with the revise core and the approved
    // run in the jobs materializer, so a revised payload is judged too).
    const refusal = commandPolicyRefusal(command);
    if (refusal) {
      logger.warn({ command, userId }, "Blocked command by policy");
      return c.json({ status: "denied", message: refusal });
    }

    // Validate working directory (prevent path traversal)
    const dirResult = validateWorkingDir(workingDir);
    if (dirResult.error) {
      return c.json({ status: "denied", message: dirResult.error }, 400);
    }

    try {
      const { checkPermissionOrPropose, proposedMessageFor } =
        await import("../../../utils/permission-check.js");
      const { dispatchOwed, oweEvent } = await import("@synap/events");

      // Permission check — goes through proposal system
      const permResult = await checkPermissionOrPropose({
        userId,
        agentUserId,
        workspaceId,
        subjectType: "command",
        action: "execute",
        // "agent" is not a valid EventSource — agent identity is on agentUserId; see SynapEventSchema
        source: "intelligence",
        data: { command, workingDir, reason },
        threadId: undefined,
        reasoning: reason,
        sourceMessageId,
      });

      if ("denied" in permResult && permResult.denied) {
        return c.json({
          status: "denied",
          message: (permResult as { denied: true; reason: string }).reason,
        });
      }

      if ("proposalId" in permResult) {
        return jsonGoverned(c, {
          status: "proposed",
          proposalId: permResult.proposalId,
          summary: permResult.summary,
          reasoning: permResult.reasoning,
          reviewPath: permResult.reviewPath,
          reviewUrl: permResult.reviewUrl,
          message: proposedMessageFor(
            permResult.proposalType,
            "Command proposed for approval"
          ),
        });
      }

      // Granted — execute the command
      const { execFileSync } = await import("child_process");
      let stdout = "";
      let stderr = "";
      let exitCode = 0;

      try {
        const result = execFileSync("/bin/sh", ["-c", command], {
          timeout: timeoutMs,
          maxBuffer: 1024 * 1024,
          cwd: dirResult.dir,
          encoding: "utf-8",
          env: buildSafeEnv(),
        });
        stdout = String(result ?? "");
      } catch (execErr: unknown) {
        const err = execErr as {
          stdout?: string;
          stderr?: string;
          status?: number;
          message?: string;
        };
        stdout = err.stdout ?? "";
        stderr = err.stderr ?? err.message ?? "";
        exitCode = err.status ?? 1;
      }

      // Truncate output to prevent massive payloads
      const MAX_OUTPUT = 50_000;
      if (stdout.length > MAX_OUTPUT)
        stdout = stdout.slice(0, MAX_OUTPUT) + "\n... (truncated)";
      if (stderr.length > MAX_OUTPUT)
        stderr = stderr.slice(0, MAX_OUTPUT) + "\n... (truncated)";

      // Redact potential secrets from output before returning
      stdout = redactSecrets(stdout);
      stderr = redactSecrets(stderr);

      // OWED (durable events E-δ1): the command ran, so its fact is owed in
      // its own short transaction and delivered (automations, webhooks),
      // never fired and forgotten. A failed owe is said loudly but never
      // fails the answer: the command already ran, and a retry would run it
      // again.
      if (workspaceId) {
        try {
          const owed = await db.transaction((tx) =>
            oweEvent(tx, {
              subjectType: "command",
              action: "execute",
              subjectId: randomUUID(),
              userId,
              workspaceId,
              data: {
                command,
                workingDir,
                exitCode,
                reason,
                stdoutPreview: stdout.slice(0, 500),
              },
              delivery: "full",
            })
          );
          await dispatchOwed(owed);
        } catch (oweErr) {
          logger.error(
            { err: oweErr, workspaceId },
            "commands.execute: the executed command's fact could not be owed"
          );
        }
      }

      return c.json({
        status: "executed",
        exitCode,
        stdout,
        stderr,
      });
    } catch (err) {
      logger.error({ err, command }, "commands.execute failed");
      return c.json(
        { error: err instanceof Error ? err.message : "Unknown error" },
        httpStatusForTrpcError(err)
      );
    }
  });
}
