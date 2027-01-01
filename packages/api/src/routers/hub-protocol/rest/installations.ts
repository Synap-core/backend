/**
 * Hub Protocol REST — installations, the person's side (installer
 * reconciliation f75fbb48 §3.3–§3.4): what is installed on which of the
 * person's computers, and the governed ask to change it.
 *
 *   GET  /installations           ?computer=me | computerId, capabilityKey → { items }
 *   POST /installations/request   { capabilityKey, action, computer?, version?, sessionId? }
 *                                 → { status: approved | installed | already_on_pod | proposed, … }
 *
 * `computer: "me"` (the default for the request, and a query value for the
 * read) is the computer the caller's key speaks for: the computer's own key,
 * or an agent hosted on it. A scoped key reads per its grant
 * (`installation`); a computer's own key whose grant does not name it still
 * reads what is installed on itself, and nothing else. Otherwise `computerId` names one of the person's
 * computers (a stranger's is 404, no oracle).
 *
 * The request is governed (`installation/request`): a person's ask applies;
 * an agent's install, update or removal is a proposal the person approves.
 * Approval is once per (capability, computer): a verify, or an install of
 * the version already approved (a repair), asks nobody and only queues the
 * job. The computer must have "Installs from the pod" on, and the
 * capability's `placement` must allow it. The rule is `requestInstallation`
 * (services/installations/request-installation.ts), which MCP
 * `synap_request_installation` asks through too.
 *
 * `computer: "pod"` (any case) names the pod itself: only `install`, and the
 * capability comes from Synap's catalog through the one marketplace door
 * (`requestPodInstall`, the same rule as the MCP door's "pod" target). A
 * person's ask installs it (`installed`), one already on the pod answers
 * `already_on_pod`, an agent's is a `capability.install` proposal. On a
 * computer, this door names an installed capability only: adding one to a
 * computer from the catalog is the MCP door's.
 *
 * What the computer OBSERVED is never written here: only its own key with
 * `host.runner`, through `/host-jobs/*`.
 */

import { createRoute, z } from "@hono/zod-openapi";
import type { Context } from "hono";
import {
  hasScope,
  httpStatusForTrpcError,
  logger,
  refuseStaleDeviceSession,
  type HubHono,
  type HubVariables,
} from "./_shared.js";
import { ErrorSchema, trpcErrorResponses } from "./_codecs/_openapi.js";
import { requireOwnedSessionHandle } from "../_middleware/session.js";
import { jsonGoverned } from "../proposal-response.js";
import { getRequestGrant } from "@synap/database";
import { AccessContext } from "../../../access/index.js";
import {
  GRANT_DOOR_UNSUPPORTED,
  installationsReadableByGrant,
} from "../../../access/grant-door-fence.js";
import {
  INSTALLATION_REQUEST_ACTIONS,
  listComputerOwnInstallations,
  listInstallations,
  INSTALLATION_WAITING_REASONS,
  loadPersonsComputer,
  resolveCallerComputer,
  type ComputerRef,
} from "../../../services/installations/installations.js";
import {
  requestInstallation,
  requestPodInstall,
} from "../../../services/installations/request-installation.js";

type C = Context<{ Variables: HubVariables }>;

const InstallationSchema = z
  .object({
    id: z.string(),
    computerId: z.string(),
    computerName: z.string(),
    capabilityKey: z.string(),
    kind: z.enum(["service", "tool"]),
    status: z.enum([
      "planned",
      "installing",
      "installed",
      "updating",
      "removing",
      "removed",
      "failed",
    ]),
    statusDetail: z.string().nullable(),
    desiredState: z.enum(["installed", "removed"]),
    desiredVersion: z.string().nullable(),
    approvedAt: z.string().nullable(),
    observedVersion: z.string().nullable(),
    observedOs: z.string().nullable(),
    observedArch: z.string().nullable(),
    verifiedAt: z.string().nullable(),
    health: z
      .enum(["ok", "degraded", "drifted", "stale", "unknown", "failed"])
      .nullable(),
    healthDetail: z.string().nullable(),
    settings: z
      .record(z.string(), z.unknown())
      .describe(
        "What the person entered for this tool on this computer, as approved (`{}` when it declares none)"
      ),
    postInstall: z
      .object({
        steps: z.array(z.string()),
        url: z.string().optional(),
      })
      .nullable()
      .describe(
        "The steps the person does once it is installed, for this computer's system; null when it declares none (or its block is broken: see postInstallProblem)"
      ),
    postInstallProblem: z
      .string()
      .nullable()
      .describe(
        "The approved snapshot's post-install block no longer passes the computer contract: why. Null when it is fine"
      ),
    toolState: z
      .object({
        state: z.enum(["running", "paused", "stopped"]),
        reason: z.string().nullable(),
        since: z.string().nullable(),
        reportedAt: z.string(),
      })
      .nullable()
      .describe(
        "What the tool last said about itself (running, paused by the person, or stopped with its reason); null when it said nothing or what it said is older than its check window"
      ),
    waiting: z
      .object({
        reason: z.enum(INSTALLATION_WAITING_REASONS),
        text: z.string(),
        since: z.string().nullable(),
      })
      .nullable()
      .describe(
        "Why a planned installation has not started: the switch is off (INSTALLS_OFF), it is on but no live key of the computer carries it (INSTALLS_KEY_MISSING), the computer's worker was refused since it last asked for work because the key it sends lacks the permission (KEY_REFUSED, refused at `since`), no job of it is queued because it waits for a prerequisite (PREREQUISITE) or nothing queued it (NOT_QUEUED), the computer's runner never asked for work (RUNNER_NEVER_SEEN) or not since `since` (RUNNER_QUIET), else QUEUED; `text` is the sentence for the person. Null when it is not planned or a job of it is running"
      ),
    updatedAt: z.string(),
  })
  .openapi("Installation");

export const InstallationRequestBodySchema = z
  .object({
    capabilityKey: z.string().min(1).max(200),
    action: z.enum(INSTALLATION_REQUEST_ACTIONS),
    /** "me" (default) = the caller's own computer; "pod" = the pod itself; else a computer id. */
    computer: z.string().min(1).max(200).optional(),
    version: z.string().min(1).max(128).optional(),
    sessionId: z.string().uuid().optional(),
    /**
     * Install or update: settings for this tool on this computer
     * (`manifest.settings`), merged over the ones kept, then the defaults.
     * A key `null` clears it. A bad value is a 400 `INVALID_SETTINGS`.
     */
    settings: z.record(z.string(), z.unknown()).optional(),
  })
  .strict()
  .openapi("InstallationRequest");

const NOT_A_COMPUTER = {
  code: "NOT_A_COMPUTER",
  error:
    'computer "me" needs a computer\'s own key, or an agent running on that computer. Pass a computer id instead.',
} as const;

function scopeDenied(c: C, scope: "hub-protocol.read" | "hub-protocol.write") {
  if (hasScope((c.get("scopes") as string[] | undefined) ?? [], scope))
    return null;
  return c.json({ error: `Insufficient scope: ${scope} required` }, 403);
}

const callerOf = (c: C) => ({
  userId: c.get("userId") as string,
  agentUserId: (c.get("agentUserId") as string | undefined) ?? null,
});

/** The computer a request names: "me" (the caller's) or one of the person's. */
async function computerFor(
  c: C,
  computer: string | undefined
): Promise<ComputerRef | "not_a_computer" | "not_found"> {
  if (!computer || computer === "me") {
    return (await resolveCallerComputer(callerOf(c))) ?? "not_a_computer";
  }
  return (
    (await loadPersonsComputer(callerOf(c).userId, computer)) ?? "not_found"
  );
}

export function registerInstallationsRoutes(app: HubHono): void {
  // ── POST /installations/request (static, before any /:id) ────────────────
  app.openapi(
    createRoute({
      method: "post",
      path: "/installations/request",
      tags: ["Installations"],
      summary:
        "Ask for a capability on one of your computers (install, update to a version, check or remove), or on the pod itself (`computer: \"pod\"`, install only, from Synap's catalog). An agent's install, update or removal becomes a proposal",
      request: {
        body: {
          content: {
            "application/json": { schema: InstallationRequestBodySchema },
          },
        },
      },
      responses: {
        ...trpcErrorResponses,
        200: {
          description:
            'Applied. On a computer (`approved`): the asked state is recorded and the job, when one is due, is queued. On the pod (`computer: "pod"`): `installed` (added from Synap\'s catalog), or `already_on_pod`',
          content: {
            "application/json": {
              schema: z
                .union([
                  z
                    .object({
                      status: z.literal("approved"),
                      installationId: z.string(),
                      jobId: z.string().nullable(),
                    })
                    .openapi("InstallationRequested"),
                  z
                    .object({ status: z.literal("installed") })
                    .openapi("InstallationInstalledOnPod"),
                  z
                    .object({
                      status: z.literal("already_on_pod"),
                      capabilityKey: z.string(),
                    })
                    .openapi("InstallationAlreadyOnPod"),
                ])
                .openapi("InstallationRequestApplied"),
            },
          },
        },
        202: {
          description:
            "An agent's ask, proposed for the person's approval (`{ status: 'proposed', proposalId, reviewUrl }`)",
          content: {
            "application/json": {
              schema: z
                .object({
                  status: z.literal("proposed"),
                  proposalId: z.string(),
                  reviewUrl: z.string().optional(),
                  message: z.string(),
                })
                .openapi("InstallationRequestProposed"),
            },
          },
        },
        400: {
          description:
            "The settings are not valid (`code: INVALID_SETTINGS`): each problem by setting key in `problems` (`key: null` = the whole set), or settings sent with a check or a removal",
          content: {
            "application/json": {
              schema: z
                .object({
                  code: z.literal("INVALID_SETTINGS"),
                  error: z.string(),
                  problems: z
                    .array(
                      z.object({
                        key: z
                          .string()
                          .nullable()
                          .describe(
                            "The setting's key; null when the problem is with the whole set"
                          ),
                        message: z.string(),
                      })
                    )
                    .optional(),
                })
                .openapi("InstallationSettingsInvalid"),
            },
          },
        },
        409: {
          description:
            'The computer cannot take it ("Installs from the pod" is off, or its placement refuses it), or nothing is installed to check or remove. A capability whose stored computer blocks (settings, login item, post-install) no longer pass the contract (`code: BROKEN_DEFINITION`). On the pod (`computer: "pod"`): an action other than install, or a capability that runs only on a computer (`code: CANNOT_INSTALL`)',
          content: { "application/json": { schema: ErrorSchema } },
        },
      },
    }),
    async (c) => {
      const denied = scopeDenied(c, "hub-protocol.write");
      if (denied) return denied as never;
      const req = c.req.valid("json");
      const { userId, agentUserId } = callerOf(c);
      try {
        // The pod itself, before any computer is looked up: the one rule
        // (`requestPodInstall`), shared with MCP `synap_request_installation`.
        if (req.computer?.trim().toLowerCase() === "pod") {
          // A person's install applies the template, which can enrol an agent
          // in a space (a credential): a Synap app's device session must have
          // signed in recently (tripwire credential-doors-refuse-device-session).
          const stale = refuseStaleDeviceSession(c);
          if (stale) return stale as never;
          if (req.action !== "install")
            return c.json(
              {
                code: "CANNOT_INSTALL",
                error:
                  "On the pod, ask only to install: a capability on the pod is updated or removed from the Marketplace.",
              },
              409
            ) as never;
          const pod = await requestPodInstall({
            userId,
            agentUserId,
            capabilityKey: req.capabilityKey,
          });
          if (pod.status === "refused")
            return c.json(
              {
                code: pod.code,
                error: pod.error,
                ...(pod.reason ? { reason: pod.reason } : {}),
              },
              pod.httpStatus
            ) as never;
          if (pod.status === "proposed")
            return jsonGoverned(c, {
              status: "proposed" as const,
              proposalId: pod.proposalId,
              reviewUrl: pod.reviewUrl,
              message: `Proposed: ${req.capabilityKey} is added to the pod once the person approves it.`,
            }) as never;
          if (pod.status === "installed")
            return c.json({ status: "installed" as const }, 200);
          return c.json(
            {
              status: "already_on_pod" as const,
              capabilityKey: pod.capabilityKey,
            },
            200
          );
        }
        const computer = await computerFor(c, req.computer);
        if (computer === "not_a_computer")
          return c.json(NOT_A_COMPUTER, 403) as never;
        if (computer === "not_found")
          return c.json({ error: "Computer not found" }, 404) as never;
        // The one rule (`requestInstallation`), shared with MCP
        // `synap_request_installation`. On a computer this door names an
        // installed capability only: adding one to a computer from the
        // catalog is the MCP door's.
        const sessionId = await requireOwnedSessionHandle(
          userId,
          null,
          req.sessionId
        );
        const out = await requestInstallation({
          userId,
          agentUserId,
          computer,
          capabilityKey: req.capabilityKey,
          action: req.action,
          version: req.version ?? null,
          ...(sessionId ? { sessionId } : {}),
          ...(req.settings ? { settings: req.settings } : {}),
        });
        if (out.status === "refused")
          return c.json(
            out.code === "DENIED"
              ? { error: out.error }
              : {
                  code: out.code,
                  error: out.error,
                  ...(out.problems ? { problems: out.problems } : {}),
                },
            out.httpStatus
          ) as never;
        if (out.status === "proposed")
          return jsonGoverned(c, {
            status: "proposed" as const,
            proposalId: out.proposalId,
            reviewUrl: out.reviewUrl,
            message: out.message,
          }) as never;
        return c.json(
          {
            status: "approved" as const,
            installationId: out.installationId,
            jobId: out.jobId,
          },
          200
        );
      } catch (err) {
        logger.error({ err }, "POST /installations/request failed");
        return c.json(
          { error: "Could not record the request" },
          httpStatusForTrpcError(err)
        ) as never;
      }
    }
  );

  // ── GET /installations ───────────────────────────────────────────────────
  app.openapi(
    createRoute({
      method: "get",
      path: "/installations",
      tags: ["Installations"],
      summary:
        "What is installed on your computers: this computer (`computer=me`), one computer, the computers that have one capability, or all",
      request: {
        query: z.object({
          computer: z.string().optional(),
          capabilityKey: z.string().optional(),
        }),
      },
      responses: {
        ...trpcErrorResponses,
        200: {
          description: "Your computers' installations, health derived at read",
          content: {
            "application/json": {
              schema: z
                .object({ items: z.array(InstallationSchema) })
                .openapi("Installations"),
            },
          },
        },
      },
    }),
    async (c) => {
      const denied = scopeDenied(c, "hub-protocol.read");
      if (denied) return denied as never;
      const { computer, capabilityKey } = c.req.valid("query");
      try {
        // The fence admits every scoped key here (grant-door-fence.ts): a
        // key whose grant does not read `installation` is served only when
        // it is a computer's OWN key, and then only what is on that computer.
        if (!installationsReadableByGrant(getRequestGrant())) {
          const own = await resolveCallerComputer(callerOf(c));
          if (!own || own.id !== callerOf(c).agentUserId)
            return c.json(
              { error: GRANT_DOOR_UNSUPPORTED, code: "GRANT_DOOR_UNSUPPORTED" },
              403
            ) as never;
          if (computer !== "me" && computer !== own.id)
            return c.json(
              {
                code: "OWN_COMPUTER_ONLY",
                error: `This key reads only what is installed on ${own.name}: ask with computer=me.`,
              },
              403
            ) as never;
          const items = await listComputerOwnInstallations(
            own,
            capabilityKey ? { capabilityKey } : {}
          );
          return c.json({ items }, 200);
        }
        let computerId: string | undefined;
        if (computer) {
          const ref = await computerFor(c, computer);
          if (ref === "not_a_computer")
            return c.json(NOT_A_COMPUTER, 403) as never;
          // A stranger's computer reads as empty, never as an error: no oracle.
          if (ref === "not_found") return c.json({ items: [] }, 200);
          computerId = ref.id;
        }
        const items = await listInstallations(
          AccessContext.agent(callerOf(c)),
          {
            ...(computerId ? { computerId } : {}),
            ...(capabilityKey ? { capabilityKey } : {}),
          }
        );
        return c.json({ items }, 200);
      } catch (err) {
        logger.error({ err }, "GET /installations failed");
        return c.json(
          { error: "Could not read your computers' installations" },
          httpStatusForTrpcError(err)
        ) as never;
      }
    }
  );
}
