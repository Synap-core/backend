/**
 * Workspaces router — shared helpers used across the CRUD, invites,
 * definition-engine, and mcp-servers clusters. Moved verbatim out of
 * `workspaces.ts` during router-decomposition Wave 6 — no logic changed.
 */

import { config, createLogger } from "@synap-core/core";
import { DAY_MS } from "@synap-core/types/time";
import {
  db,
  eq,
  podCpAuthHeaders,
  users,
  type PodUserAccess,
} from "@synap/database";
import type { InviteType } from "@synap/database/schema";
import { getBoss } from "@synap/events";
import {
  isRetryableCpStatus,
  CP_INVITE_LIFECYCLE_RETRY_OPTIONS,
  CP_INVITE_LIFECYCLE_RETRY_QUEUE,
  type CpInviteLifecycleRetryJobData,
} from "@synap/jobs/workers/cp-invite-lifecycle-retry.js";
import type { PackagePostWorkspaceBody } from "../../services/package-apply-post-workspace.js";
import type { LoopDefinition, LoopPlaybookDef } from "@synap/playbooks";
import type { PlaybookDefinition } from "../../schemas/playbook-definition.js";

export const logger: ReturnType<typeof createLogger> = createLogger({
  module: "workspaces",
});

/**
 * The `definition` fields the post-workspace body-builder reads. A structural
 * slice of `createFromDefinition`'s zod input — the two disagreed silently
 * before: `definition.automations` here is the LOOP-style
 * `{trigger, action:{playbookSlug}}` shape (materialized as a loop TRIGGER),
 * NOT the graph-flow `PackagePostWorkspaceBody['automations']`
 * (`{triggerType, flowDefinition}`). The compose-overlay caller used to
 * `input.definition as unknown as PackagePostWorkspaceBody`, which fed loop-style
 * automations into the graph-automation applier step → every one threw
 * (undefined `triggerType`) and was silently swallowed. Building the body HERE,
 * the same way the normal-create branch does, is the one door both use.
 */
export interface CreateDefinitionPostWorkspaceSlice {
  /**
   * The parsed ONE playbook definition (schemas/playbook-definition.ts) plus
   * this door's grant shape. Typed off the schema, never a hand-listed field
   * set — the hand list is what dropped `scope` / `stages` / `criteria` /
   * `metadata` before the body builder could forward them.
   */
  playbooks?: Array<
    Omit<Partial<PlaybookDefinition>, "grants"> & {
      name: string;
      /**
       * Authored either as bare NAMES (the Hub door's form, what templates write)
       * or as `{kind, ref}` objects. Only the object form carries a resolvable id
       * for the loop applier — see the narrowing in the body builder.
       */
      grants?: Array<string | { kind: string; ref: string }>;
    }
  >;
  automations?: Array<{
    name: string;
    description?: string;
    trigger: {
      type: "cron" | "event" | "manual";
      cron?: string;
      eventType?: string;
    };
    action: {
      type: "playbook_run";
      playbookSlug: string;
      params?: Record<string, unknown>;
    };
  }>;
  /**
   * Graph-flow automations from workspace templates. This stays separate from
   * `automations` above: that historical field represents LOOP playbook
   * triggers and has a different wire contract.
   */
  flowAutomations?: PackagePostWorkspaceBody["automations"];
  capabilities?: PackagePostWorkspaceBody["capabilities"];
  actionPlacements?: PackagePostWorkspaceBody["actionPlacements"];
  /** Template rules — forwarded verbatim; `applyTemplateRules` parses them. */
  rules?: PackagePostWorkspaceBody["rules"];
  /**
   * Declared skills — forwarded verbatim; `applyTemplateSkills` parses them and
   * links each to the space's brief (approved ones only).
   */
  skills?: PackagePostWorkspaceBody["skills"];
}

/**
 * Build the shared `applyPackagePostWorkspace` body from a
 * `createFromDefinition` definition: capabilities install alongside a single
 * autonomy `loops[]` entry carrying playbooks + their loop-style automation
 * triggers, plus `actionPlacements` merged into settings. Used by BOTH the
 * normal-create and compose-overlay branches so a loop-style definition can
 * never be misrouted into the graph-automation applier step.
 */
export function buildPostWorkspaceBodyFromDefinition(
  definition: CreateDefinitionPostWorkspaceSlice,
  targetWorkspaceId: string
): PackagePostWorkspaceBody {
  const playbookDefs = definition.playbooks;
  const automationDefs = definition.automations;
  const hasLoop =
    (playbookDefs && playbookDefs.length > 0) ||
    (automationDefs && automationDefs.length > 0);
  const loopDef: LoopDefinition | undefined = hasLoop
    ? {
        key: `workspace-${targetWorkspaceId}`,
        name: "Workspace loop",
        // Loop playbook defs are "stored loosely, validated at the boundary"
        // (see LoopPlaybookDef) — cast the mapped array once rather than field
        // by field. Mirrors the pre-extraction inline literal's contextual typing.
        // SPREAD the whole parsed definition, then override only what the loop
        // shape needs. A fixed field list here is what silently dropped
        // `scope` / `stages` / `criteria` / `metadata` (grants.yaml's 6-step
        // project method reached the loop applier as a stageless session).
        playbooks: (playbookDefs ?? []).map((pb) => ({
          ...pb,
          ref: pb.name,
          // Grants may be authored as bare NAMES (the Hub door's form) or as
          // `{kind, ref}`. The loop applier writes `toId: g.id` straight into a
          // link row, so it needs a real row id — a NAME cannot be resolved
          // here (this is a pure function with no db). Objects pass through;
          // names are left to the Hub / approve-executor door, which resolves
          // them properly via `resolveGrantRefs`. Dropping them here keeps the
          // install succeeding instead of writing link rows pointing at a name.
          grants: pb.grants
            ?.filter(
              (g): g is { kind: "tool" | "skill" | "command"; ref: string } =>
                typeof g !== "string"
            )
            .map((g) => ({ kind: g.kind, id: g.ref })),
        })) as unknown as LoopPlaybookDef[],
        triggers: (automationDefs ?? []).map((auto) => ({
          name: auto.name,
          description: auto.description,
          trigger: {
            type: auto.trigger.type,
            cron: auto.trigger.cron,
            eventType: auto.trigger.eventType,
          },
          playbookRef: auto.action.playbookSlug,
          params: auto.action.params,
        })),
      }
    : undefined;
  return {
    automations: definition.flowAutomations,
    capabilities: definition.capabilities,
    loops: loopDef
      ? [{ definition: loopDef as unknown as Record<string, unknown> }]
      : undefined,
    actionPlacements: definition.actionPlacements,
    rules: definition.rules,
    skills: definition.skills,
  };
}

function getWorkspaceVisibility(settings: unknown): string {
  if (!settings || typeof settings !== "object") return "members";
  const visibility = (settings as Record<string, unknown>).workspaceVisibility;
  return typeof visibility === "string" ? visibility : "members";
}

/**
 * The pod-visibility gate for admin materialization. Exported so the
 * materialization tripwire can assert the EXACT predicate the create /
 * createFromDefinition / updateMemberRole triggers use to decide whether to
 * materialize pod admins — `true` ONLY for pod_visible / pod_joinable, so a
 * private workspace is never widened.
 */
export function isPodReadableWorkspace(settings: unknown): boolean {
  const visibility = getWorkspaceVisibility(settings);
  return visibility === "pod_visible" || visibility === "pod_joinable";
}

/**
 * The pod's own name, when the deploy set one — sent only as a CLAIM. The CP
 * identifies a pod-signed caller by its key, so a pod with no name (every
 * installer-built pod: neither env var is set) is still recognised; only a
 * legacy shared-key pod needs the name for the CP to know who it is.
 */
function podSubdomainClaim(): { podSubdomain?: string } {
  const name =
    process.env.POD_SUBDOMAIN?.trim() || process.env.SERVER_DOMAIN?.trim();
  return name ? { podSubdomain: name } : {};
}

/**
 * POST an invite record to the CP's `/internal/*`, authenticated by the pod's
 * one pod→CP credential door. No credential (a self-hosted pod) = not sent.
 * A non-2xx answer THROWS, so the caller's `.catch` logs a refused sync
 * instead of reading it as a recorded one.
 */
/** A CP answer that was not 2xx; `status` says whether a later try could pass. */
class CpRefusedError extends Error {
  constructor(
    message: string,
    readonly status: number
  ) {
    super(message);
    this.name = "CpRefusedError";
  }
}

async function sendToCp(
  cpUrl: string,
  path: string,
  body: unknown
): Promise<unknown> {
  const auth = await podCpAuthHeaders({
    purpose: "invites",
    legacy: "internal-key",
    controlPlaneUrl: cpUrl,
  });
  if (!auth) return null;
  const res = await fetch(`${cpUrl}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...auth.headers },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    throw new CpRefusedError(
      `Control Plane ${path} answered ${res.status}: ${await cpErrorText(res)}`,
      res.status
    );
  }
  return res.json().catch(() => null);
}

/** The `{error}` / `{reason}` a CP answer carries, else its status text. */
async function cpErrorText(res: Response): Promise<string> {
  const text = await res.text().catch(() => "");
  try {
    const parsed = JSON.parse(text) as { error?: unknown; reason?: unknown };
    const message = parsed.error ?? parsed.reason;
    if (typeof message === "string" && message) return message;
    // JSON with no sentence in it (a validator's error object): never shown raw.
    return res.statusText || "no detail";
  } catch {
    /* not JSON — fall through to the raw text */
  }
  return text.slice(0, 200) || res.statusText || "no detail";
}

/**
 * Why no email is known to have gone:
 *  - `no_mailer`: this pod has nothing to send WITH (no Control Plane, or none
 *    that knows this pod), so no retry can help;
 *  - `no_answer`: it was asked and did not answer in time. The email may STILL
 *    arrive: never say it was not sent;
 *  - `not_sent`: it did not go.
 */
export type InviteEmailIssue = "no_mailer" | "no_answer" | "not_sent";

export type CpInviteEmailResult =
  { sent: true } | { sent: false; reason: string; issue: InviteEmailIssue };

/**
 * What an invite door answers about its email. `emailIssue` is always sent; it
 * is typed optional so a client written before it still typechecks.
 */
export function emailAnswer(email: CpInviteEmailResult): {
  emailSent: boolean;
  /** Why no email went; null when it did. The invite link still works. */
  emailError: string | null;
  emailIssue?: InviteEmailIssue | null;
} {
  return email.sent
    ? { emailSent: true, emailError: null, emailIssue: null }
    : { emailSent: false, emailError: email.reason, emailIssue: email.issue };
}

/** How long the inviter waits: the invite's link comes with this answer. */
const INVITE_EMAIL_TIMEOUT_MS = 10_000;

const NO_ANSWER: CpInviteEmailResult = {
  sent: false,
  issue: "no_answer",
  reason:
    "The Control Plane did not answer in time; the email may still arrive.",
};

const isTimeout = (err: unknown) =>
  err instanceof Error && err.name === "TimeoutError";

/** A proxy in front of the Control Plane gave up waiting: same doubt. */
const GATEWAY_TIMEOUTS = new Set([504, 524]);

/**
 * Ask the CP to email an invite, and report what actually happened. A
 * refusal (non-2xx), a skipped send (`{sent:false, reason}` — e.g. no active
 * subscription) and an unreachable CP are each `sent: false` WITH the reason,
 * so the inviter learns the email did not go. Never throws: the invite row
 * already exists and its link still works.
 */
export async function sendCpInviteEmail(
  cpUrl: string,
  body: Record<string, string>
): Promise<CpInviteEmailResult> {
  try {
    const auth = await podCpAuthHeaders({
      purpose: "invites",
      legacy: "internal-key",
      controlPlaneUrl: cpUrl,
    });
    if (!auth) {
      return {
        sent: false,
        issue: "no_mailer",
        reason:
          "This pod holds no Control Plane credential, so no invite email was sent.",
      };
    }
    const res = await fetch(`${cpUrl}/internal/invite-email`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...auth.headers },
      body: JSON.stringify({ ...body, ...podSubdomainClaim() }),
      signal: AbortSignal.timeout(INVITE_EMAIL_TIMEOUT_MS),
    });
    if (GATEWAY_TIMEOUTS.has(res.status)) {
      logger.warn({ status: res.status }, "Invite email: no answer in time");
      return NO_ANSWER;
    }
    if (res.status === 401 && auth.via === "internal-key") {
      // The key every pod shared, no longer accepted: this pod never enrolled
      // its own.
      const reason =
        "This pod is not enrolled with its Control Plane, so no invite email was sent.";
      logger.warn({ status: res.status, reason }, "Invite email not sent");
      return { sent: false, issue: "no_mailer", reason };
    }
    if (!res.ok) {
      const reason = `The Control Plane refused the invite email (${res.status}): ${await cpErrorText(res)}`;
      logger.warn({ status: res.status, reason }, "Invite email not sent");
      return { sent: false, issue: "not_sent", reason };
    }
    const answer = (await res.json().catch((err: unknown) => {
      if (isTimeout(err)) throw err;
      return null;
    })) as {
      sent?: unknown;
      reason?: unknown;
    } | null;
    if (answer?.sent === true) return { sent: true };
    const reason =
      typeof answer?.reason === "string" && answer.reason
        ? answer.reason
        : "The Control Plane did not send the invite email.";
    logger.warn({ reason }, "Invite email not sent");
    return { sent: false, issue: "not_sent", reason };
  } catch (err) {
    if (isTimeout(err)) {
      logger.warn({ err }, "Invite email: no answer in time");
      return NO_ANSWER;
    }
    logger.warn({ err }, "Invite email not sent: Control Plane unreachable");
    return {
      sent: false,
      issue: "not_sent",
      reason: `The Control Plane could not be reached: ${
        err instanceof Error ? err.message : String(err)
      }`,
    };
  }
}

/** How long an invite link stays open: one rule for every invite type. */
export const INVITE_TTL_MS = 7 * DAY_MS;

/**
 * Email ONE invite through the Control Plane: the one body builder behind
 * `workspaces.createInvite` and the share doors' person invites
 * (`share-service.ts`, type `project`; `page-share.ts`, type `page`). The CP
 * links the email to this pod's console invite page
 * (`<console>/invite/<token>`), from its own row for this pod. Never throws: no CP, no credential, a refusal (a CP that does not know
 * the type answers non-2xx) and an unreachable CP each come back as
 * `sent: false` WITH the reason, and the invite (already written) stays
 * copyable.
 */
export async function emailInvite(input: {
  type: InviteType;
  email: string;
  role: string;
  inviteToken: string;
  inviterUserId: string;
  /** A workspace invite: the space's name. */
  workspaceName?: string | null;
  /** A project invite: the project the guest seat is on. */
  projectName?: string | null;
  /** A project or page invite: the title of what is shared. */
  resourceTitle?: string | null;
  /** A page invite: when the share itself ends, if it does. */
  accessEndsAt?: Date | null;
}): Promise<CpInviteEmailResult> {
  const cpUrl = config.server.controlPlaneUrl;
  if (!cpUrl) {
    return {
      sent: false,
      issue: "no_mailer",
      reason:
        "This pod is not connected to a Control Plane, so no invite email was sent.",
    };
  }
  let inviter: { name: string | null } | undefined;
  try {
    inviter = await db.query.users.findFirst({
      where: eq(users.id, input.inviterUserId),
      columns: { name: true },
    });
  } catch (err) {
    logger.warn({ err }, "Invite email not sent: the inviter was not read");
    return {
      sent: false,
      issue: "not_sent",
      reason: "The pod could not read who is inviting.",
    };
  }
  const body: Record<string, string> = {
    type: input.type,
    email: input.email,
    inviterName: inviter?.name ?? "A Synap user",
    role: input.role,
    inviteToken: input.inviteToken,
    clientHint: "auto",
    // This pod redeems its own invites: the CP links the email to this
    // pod's console invite page (`<console>/invite/<token>`), derived
    // from the CP's row for this pod, never from anything sent here.
    orchestration: "pod_local",
  };
  const backendOrigin =
    process.env.PUBLIC_BACKEND_URL || process.env.SYNAP_INSTANCE_URL;
  if (backendOrigin) body.backendOrigin = backendOrigin;
  if (input.workspaceName) body.workspaceName = input.workspaceName;
  if (input.projectName) body.projectName = input.projectName;
  if (input.resourceTitle) body.resourceTitle = input.resourceTitle;
  if (input.accessEndsAt) body.accessEndsAt = input.accessEndsAt.toISOString();
  return sendCpInviteEmail(cpUrl, body);
}

/**
 * Does the address this invite is for already have a Synap Cloud account?
 * Asked of the Control Plane from the pod's SERVER with the invite it holds
 * (`/internal/invites/account-status`: only the calling pod's own pending
 * invite is answered, one uniform 404 otherwise). The invite page uses it to
 * send a newcomer to sign-up (`prompt=create`) and a returning person to
 * sign-in. At most `ACCOUNT_STATUS_TIMEOUT_MS`; any failure, refusal or odd
 * answer is `null` (no prompt: the person lands on sign-in). Nothing here
 * logs the token, the email or the answer.
 */
export const ACCOUNT_STATUS_TIMEOUT_MS = 2000;
export async function askCpInviteAccountStatus(
  inviteToken: string
): Promise<boolean | null> {
  const cpUrl = config.server.controlPlaneUrl;
  if (!cpUrl) return null;
  try {
    const auth = await podCpAuthHeaders({
      purpose: "invites",
      legacy: "internal-key",
      controlPlaneUrl: cpUrl,
    });
    if (!auth) return null;
    const res = await fetch(`${cpUrl}/internal/invites/account-status`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...auth.headers },
      body: JSON.stringify({ ...podSubdomainClaim(), inviteToken }),
      signal: AbortSignal.timeout(ACCOUNT_STATUS_TIMEOUT_MS),
    });
    if (!res.ok) return null;
    const body = (await res.json()) as { hasAccount?: unknown };
    return typeof body.hasAccount === "boolean" ? body.hasAccount : null;
  } catch {
    return null;
  }
}

export async function notifyCpInviteSync(input: {
  type: "workspace" | "pod";
  inviteToken: string;
  email: string;
  role: string;
  workspaceId?: string | null;
  workspaceName?: string | null;
  invitedByUserId?: string | null;
  expiresAt: Date;
}) {
  const cpUrl = config.server.controlPlaneUrl;
  if (!cpUrl) return;
  const backendOrigin =
    process.env.PUBLIC_BACKEND_URL || process.env.SYNAP_INSTANCE_URL;
  const body = {
    ...podSubdomainClaim(),
    inviteToken: input.inviteToken,
    type: input.type,
    workspaceId: input.workspaceId ?? null,
    workspaceName: input.workspaceName ?? null,
    email: input.email,
    role: input.role,
    invitedByUserId: input.invitedByUserId ?? null,
    backendOrigin,
    expiresAt: input.expiresAt.toISOString(),
  };
  sendToCp(cpUrl, "/internal/invites/sync", body).catch((err) =>
    logger.warn({ err }, "Failed to sync invite to control plane")
  );
}

/**
 * Who owns the pod after an accepted ownership invite ("Change the owner"):
 * the pod's projection of the new owner and of the previous one. Read by the
 * CP's `/internal/invites/lifecycle` (`recordPodOwnershipChange`).
 */
export type CpOwnershipChange = {
  ownerAccess: PodUserAccess;
  previousOwner: { email: string; access: PodUserAccess } | null;
};

export async function notifyCpInviteLifecycle(input: {
  inviteToken: string;
  event: "accepted" | "rejected" | "revoked" | "expired";
  actorEmail?: string;
  actorUserId?: string;
  reason?: string;
  ownership?: CpOwnershipChange;
  /**
   * An accepted plain pod invite: the person's access on this pod (always a
   * plain member). The CP records it itself only when it is certain who they
   * are and that they signed in through Synap Cloud; never otherwise.
   */
  access?: PodUserAccess;
  /**
   * Wait (a few seconds at most) for the CP's answer and return whether it
   * linked the person to Synap Cloud. A failure or a silence is `false` and
   * never throws: the join does not depend on it.
   */
  awaitCloudLink?: boolean;
  /**
   * A failed first try is queued and tried again with backoff (the pod's
   * ownership notice: a lost one leaves the CP with the old owner). Awaits
   * the first try. Omitted: one try, not awaited (the other lifecycle notices).
   */
  retryIfFailed?: boolean;
}): Promise<{ cloudLinked: boolean }> {
  const cpUrl = config.server.controlPlaneUrl;
  if (!cpUrl) return { cloudLinked: false };
  const body = {
    ...podSubdomainClaim(),
    inviteToken: input.inviteToken,
    event: input.event,
    actorEmail: input.actorEmail,
    actorUserId: input.actorUserId,
    reason: input.reason,
    ...(input.ownership ? { ownership: input.ownership } : {}),
    ...(input.access ? { access: input.access } : {}),
  };
  let cloudLinked = false;
  const send = sendToCp(cpUrl, "/internal/invites/lifecycle", body)
    .then((answer) => {
      cloudLinked =
        (answer as { cloudLinked?: unknown } | null)?.cloudLinked === true;
    })
    .catch(async (err) => {
      logger.warn({ err }, "Failed to sync invite lifecycle to control plane");
      if (!input.retryIfFailed) return;
      // A permanent refusal (404, 409...) would fail again: no retry.
      if (err instanceof CpRefusedError && !isRetryableCpStatus(err.status))
        return;
      try {
        await getBoss().send(
          CP_INVITE_LIFECYCLE_RETRY_QUEUE,
          { body } satisfies CpInviteLifecycleRetryJobData,
          CP_INVITE_LIFECYCLE_RETRY_OPTIONS
        );
      } catch (queueErr) {
        logger.error(
          { err: queueErr },
          "The control plane notice could not be queued for a retry; it was not delivered"
        );
      }
    });
  if (input.retryIfFailed) await send;
  else if (input.awaitCloudLink) {
    await Promise.race([
      send,
      new Promise<void>((resolve) => setTimeout(resolve, CP_LINK_WAIT_MS)),
    ]);
  }
  return { cloudLinked };
}

/** How long an accept waits for the CP to say it linked the person. */
const CP_LINK_WAIT_MS = 4_000;
