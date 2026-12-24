/**
 * The VERCEL host of `inbound_source.connect` (decision abaaa696, the first
 * host): the source's URL and secret become two environment variables of a
 * Vercel project (the URL as Config, the secret as Secret, write-only), set
 * through the installed `vercel` capability's verbs, then production is
 * redeployed so the running site reads them. The contract is `./types.ts`;
 * the generic half (filing, mint, scrub, progress, claim) is the core's.
 */
import { z } from "zod";
import { redactForStorage } from "../../../utils/redact-secrets.js";
import {
  asRecord,
  asString,
  type HostRequestBase,
  type InboundSourceHostAdapter,
} from "./types.js";

export const VERCEL_TARGETS = ["production", "preview", "development"] as const;

export interface VercelConnectRequest extends HostRequestBase {
  host: "vercel";
  /** The host project, by id or name. */
  project: string;
  teamId?: string;
  urlEnvKey: string;
  secretEnvKey: string;
  /**
   * ONE environment: the host verb's body sends `target: ["{{target}}"]`, a
   * single value per call.
   */
  target: (typeof VERCEL_TARGETS)[number];
  redeploy: boolean;
}

export interface VercelPreviewHost {
  kind: "vercel";
  projectId: string;
  projectName: string;
  teamId: string | null;
  target: VercelConnectRequest["target"];
}

export interface VercelPreviewExtra {
  env: Array<{
    key: string;
    role: "url" | "secret";
    /** Vercel: `encrypted` = Config (readable), `sensitive` = Secret (write-only). */
    type: "encrypted" | "sensitive";
    exists: boolean;
    existingType: string | null;
  }>;
  redeploy: boolean;
}

export interface VercelReceiptFields {
  host: {
    kind: "vercel";
    projectId: string;
    projectName: string;
    target: string;
  };
  env: Array<{ key: string; type: string; id: string | null }>;
  redeploy:
    | { status: "started"; deploymentId: string; inspectorUrl: string | null }
    | { status: "skipped"; reason: string };
}

const VERCEL_VERBS = {
  getProject: "vercel_get_project",
  listEnv: "vercel_list_env_vars",
  upsertEnv: "vercel_upsert_env",
  listDeployments: "vercel_list_deployments",
  redeploy: "vercel_redeploy",
} as const;

const ENV_KEY = /^[A-Za-z_][A-Za-z0-9_]{0,254}$/;

const vercelFields = z
  .object({
    host: z.literal("vercel").default("vercel"),
    /** The host project, by id or name. */
    project: z.string().trim().min(1).max(200),
    teamId: z.string().trim().min(1).max(200).optional(),
    urlEnvKey: z.string().regex(ENV_KEY),
    secretEnvKey: z.string().regex(ENV_KEY),
    target: z.enum(VERCEL_TARGETS).default("production"),
    redeploy: z.boolean().default(true),
  })
  .strict();

export const vercelHost: InboundSourceHostAdapter<
  VercelConnectRequest,
  VercelPreviewHost,
  VercelPreviewExtra,
  VercelReceiptFields
> = {
  host: "vercel",
  label: "Vercel",
  capabilitySlug: "vercel",
  tokenHint: "a Vercel token scoped to the team that owns the project",
  tool: "vercel",
  targetNoun: "project",
  readsPhrase: "the Vercel project and its variable names",
  retrySentence:
    "Approve again to retry: the source's secret is replaced and both variables are set again.",
  schema: vercelFields,

  readStored(r) {
    const str = (k: string) =>
      typeof r[k] === "string" ? (r[k] as string) : "";
    const target = str("target") as VercelConnectRequest["target"];
    if (
      str("host") !== "vercel" ||
      !str("project") ||
      !str("urlEnvKey") ||
      !str("secretEnvKey") ||
      !VERCEL_TARGETS.includes(target)
    ) {
      return null;
    }
    return {
      host: "vercel",
      project: str("project"),
      ...(str("teamId") ? { teamId: str("teamId") } : {}),
      urlEnvKey: str("urlEnvKey"),
      secretEnvKey: str("secretEnvKey"),
      target,
      redeploy: r.redeploy === true,
    };
  },

  checkRequest(request) {
    return request.urlEnvKey === request.secretEnvKey
      ? "The URL and the secret need two different variable names."
      : null;
  },

  neededVerbs(request) {
    return [
      VERCEL_VERBS.getProject,
      VERCEL_VERBS.listEnv,
      VERCEL_VERBS.upsertEnv,
      ...(request.redeploy && request.target === "production"
        ? [VERCEL_VERBS.listDeployments, VERCEL_VERBS.redeploy]
        : []),
    ];
  },

  filingReads: [VERCEL_VERBS.getProject, VERCEL_VERBS.listEnv],

  async inspect({ request, call }) {
    const team = request.teamId ? { teamId: request.teamId } : {};
    const project = await call(VERCEL_VERBS.getProject, {
      projectIdOrName: request.project,
      ...team,
    });
    if (!project.ok) {
      return {
        ok: false,
        message:
          project.status === 404
            ? `Vercel has no project "${request.project}"${request.teamId ? ` in team ${request.teamId}` : ""} reachable with the pod's token. Check the name and the token's team.`
            : `Vercel could not be read: ${redactForStorage(project.error, 200)}`,
      };
    }
    const projectBody = asRecord(project.body);
    const projectId = asString(projectBody.id);
    const projectName = asString(projectBody.name);
    if (!projectId || !projectName) {
      return {
        ok: false,
        message: `Vercel answered for project "${request.project}" without its id and name.`,
      };
    }

    const envList = await call(VERCEL_VERBS.listEnv, {
      projectIdOrName: projectId,
      ...team,
    });
    if (!envList.ok) {
      return {
        ok: false,
        message: `Vercel's environment variables could not be read: ${redactForStorage(envList.error, 200)}`,
      };
    }
    // Keys, types and targets only: the list verb never returns values.
    const envs = (
      Array.isArray(asRecord(envList.body).envs)
        ? (asRecord(envList.body).envs as unknown[])
        : []
    ).map(asRecord);
    const envFor = (key: string) =>
      envs.find((e) => {
        const target = e.target;
        const targets = Array.isArray(target) ? target : [target];
        return e.key === key && targets.includes(request.target);
      });
    const notes: string[] = [];
    const env: VercelPreviewExtra["env"] = (
      [
        [request.urlEnvKey, "url", "encrypted"],
        [request.secretEnvKey, "secret", "sensitive"],
      ] as const
    ).map(([key, role, type]) => {
      const found = envFor(key);
      const existingType = found ? asString(found.type) : null;
      // A Secret cannot become Config in place: the URL is then sent as a
      // Secret too, so the call does what the card says.
      const keepsSecret = role === "url" && existingType === "sensitive";
      if (keepsSecret) {
        notes.push(
          `${key} is saved as a Secret on Vercel; a Secret cannot become Config in place, so it stays a Secret.`
        );
      }
      return {
        key,
        role,
        type: keepsSecret ? "sensitive" : type,
        exists: !!found,
        existingType,
      };
    });

    const trailingNotes: string[] = [];
    const redeploy = request.redeploy && request.target === "production";
    if (request.redeploy && !redeploy) {
      trailingNotes.push(
        `Only a production deploy is redeployed here; the next ${request.target} deploy picks the variables up.`
      );
    }
    return {
      ok: true,
      host: {
        kind: "vercel",
        projectId,
        projectName,
        teamId: request.teamId ?? null,
        target: request.target,
      },
      extra: { env, redeploy },
      notes,
      trailingNotes,
    };
  },

  announcedTarget(storedHost) {
    return typeof storedHost.projectId === "string" && storedHost.projectId
      ? storedHost.projectId
      : null;
  },

  targetDrift(request, now, announced) {
    return now.projectId === announced
      ? null
      : `"${request.project}" is now the Vercel project ${now.projectName} (${now.projectId}), not the one this card showed (${announced}). File the request again.`;
  },

  targetPhrase({ host }) {
    return `Vercel project ${host.projectName}`;
  },

  actionSentence({ host, extra }) {
    const vars = extra.env
      .map(
        (e) =>
          `${e.key} (${e.type === "sensitive" ? "Secret, write-only" : "Config"}${e.exists ? ", replaces the existing value" : ""})`
      )
      .join(" and ");
    const redeploy = extra.redeploy
      ? ", then redeploys production"
      : ", without a redeploy (the next deploy picks the values up)";
    return `It sets ${vars} on ${host.target}${redeploy}.`;
  },

  initialProgress: { envSet: [] },

  async deliver({
    request,
    host,
    extra,
    source,
    workspaceName,
    secret,
    call,
    stamp,
    fail,
  }) {
    // ── Env vars: one upsert per variable ──
    const team = request.teamId ? { teamId: request.teamId } : {};
    const envSet: VercelReceiptFields["env"] = [];
    for (const entry of extra.env) {
      const carriesSecret = entry.role === "secret";
      const res = await call(
        VERCEL_VERBS.upsertEnv,
        {
          projectIdOrName: host.projectId,
          key: entry.key,
          value: carriesSecret ? secret : source.url,
          type: entry.type,
          target: request.target,
          comment: `Synap inbound source "${source.name}" (${workspaceName})`,
          ...team,
        },
        carriesSecret ? { carriesSecret: secret } : undefined
      );
      const doneSoFar = envSet.length
        ? `${envSet.map((e) => e.key).join(", ")} is set.`
        : "No variable is set yet.";
      if (!res.ok) {
        throw fail(`Vercel refused ${entry.key}`, res.error, doneSoFar);
      }
      // A 201 can still report the variable as failed (`failed[]`); only the
      // created id and key are read, never the echoed `value`.
      const body = asRecord(res.body);
      const failed = Array.isArray(body.failed) ? body.failed : [];
      if (failed.length > 0) {
        const reason = asString(asRecord(asRecord(failed[0]).error).message);
        throw fail(
          `Vercel did not set ${entry.key}`,
          reason ?? "it reported the variable as failed",
          doneSoFar
        );
      }
      const created = (
        Array.isArray(body.created) ? body.created : [body.created]
      ).map(asRecord);
      const mine = created.find((c) => c.key === entry.key) ?? created[0];
      envSet.push({ key: entry.key, type: entry.type, id: asString(mine?.id) });
      await stamp({ envSet: envSet.map((e) => e.key) });
    }

    // ── Redeploy production, so the new values reach the running site ──
    let redeploy: VercelReceiptFields["redeploy"];
    if (!extra.redeploy) {
      redeploy = {
        status: "skipped",
        reason: `No redeploy asked for ${request.target}; the next deploy picks the values up.`,
      };
    } else {
      const done = "Both variables are set.";
      const list = await call(VERCEL_VERBS.listDeployments, {
        projectId: host.projectId,
        target: "production",
        state: "READY",
        limit: 1,
        ...team,
      });
      if (!list.ok) {
        throw fail("Vercel's deployments could not be read", list.error, done);
      }
      const latest = asRecord(
        (asRecord(list.body).deployments as unknown[] | undefined)?.[0]
      );
      const deploymentId = asString(latest.uid) ?? asString(latest.id);
      if (!deploymentId) {
        redeploy = {
          status: "skipped",
          reason:
            "The project has no ready production deployment; the next production deploy picks the values up.",
        };
      } else {
        const started = await call(VERCEL_VERBS.redeploy, {
          deploymentId,
          projectName: host.projectName,
          target: "production",
          ...team,
        });
        if (!started.ok) {
          throw fail("Vercel refused the redeploy", started.error, done);
        }
        const body = asRecord(started.body);
        redeploy = {
          status: "started",
          deploymentId: asString(body.id) ?? deploymentId,
          inspectorUrl: asString(body.inspectorUrl),
        };
      }
    }
    await stamp({ redeploy });

    return {
      receipt: {
        host: {
          kind: "vercel",
          projectId: host.projectId,
          projectName: host.projectName,
          target: request.target,
        },
        env: envSet,
        redeploy,
      },
      summary: `Vercel project ${host.projectName}: ${envSet.map((e) => `${e.key} set${e.type === "sensitive" ? " (Secret)" : ""}`).join(", ")}, ${request.target}. ${redeploy.status === "started" ? `Redeploy ${redeploy.deploymentId} started${redeploy.inspectorUrl ? ` (${redeploy.inspectorUrl})` : ""}.` : redeploy.reason}`,
    };
  },
};
