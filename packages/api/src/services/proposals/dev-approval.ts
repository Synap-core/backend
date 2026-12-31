/**
 * Dev-loop HUMAN GATES — `dev.plan_approval` and `dev.deploy_approval`.
 *
 * ── What these are ──────────────────────────────────────────────────────────
 * The server-side dev loop (an agent working inside a focus session on a real
 * repo) stops twice and asks a person: once BEFORE it writes code ("is this the
 * plan?") and once BEFORE it ships ("this commit passed this gate — deploy?").
 * Both stops are filed as proposals so they inherit, for free, everything the
 * governed proposal door already carries: the `proposal.created` push
 * notification with its `synap://open/proposal/<id>` deep link, the
 * `sessionId` provenance FK, the browser/relay review surfaces, and the
 * approve/reject/revise verbs.
 *
 * ── The load-bearing rule: APPROVAL RECORDS, IT NEVER RUNS ──────────────────
 * The approve executors for these two types stamp the SESSION and nothing else.
 * They do not shell out, do not deploy, do not run `gateCommand` or
 * `deployCommand`. Those strings are carried so the REVIEWER can read what the
 * agent intends to run — they are a disclosure, not an instruction, and nothing
 * on the pod ever executes them. The agent on the server polls the session, sees
 * the stamp, and acts under its own credentials on its own machine.
 *
 * That split is not a convenience. A pod-side executor that ran a shell command
 * on approval would turn every proposal reviewer into a remote-code-execution
 * trigger, and would put the command string — attacker-influenceable content, in
 * the general case — on the execution path. Keep the executors inert.
 *
 * ── The hands-off window (0595) ─────────────────────────────────────────────
 * A person may open a time-boxed window in which the pod answers their DEPLOY
 * approvals (never a plan approval): `hands-off-window.ts`. It is asked once,
 * right after the filing below, once GitHub itself says the commit's required
 * checks passed, and it too only records. Its answer is never
 * the person's: `auto_approved`, no reviewer.
 *
 * ── Why a typed wrapper over the generic POST /proposals ────────────────────
 * The generic door takes `data: Record<string, unknown>` and validates nothing,
 * so a producer that misspells `planMarkdown` files a proposal whose review body
 * renders empty and whose executor stamps a session with nothing in it. Both
 * halves would report success. These schemas are the contract the browser and
 * relay bodies read, so they are validated at the door, once.
 */

import { z } from "zod";
import { resolveStageGate } from "@synap/playbooks";
import {
  DEV_DEPLOY_APPROVAL_TYPE,
  DEV_DEPLOY_STEPS,
  describeDevDeployProposal,
} from "@synap-core/types/proposals/dev-deploy";
import { TRPCError } from "@trpc/server";
import {
  and,
  db,
  eq,
  focusSessions,
  getRequestGrant,
  ProposalStatus,
} from "@synap/database";
import { createEventBackedProposal } from "../../utils/event-backed-proposal.js";
import { isFencedGrant } from "../../access/grant-door-fence.js";
import { grantWriteDenial } from "../../utils/grant-write-check.js";
import type { HandsOffOutcome } from "./hands-off-window.js";

/** Proposal type filed before the agent writes any code. */
export const DEV_PLAN_APPROVAL_TYPE = "dev.plan_approval";
// The deploy type and its steps have ONE source, the module that words the
// approval's heading: a step added here and not there would be accepted and
// then mis-titled.
export {
  DEV_DEPLOY_APPROVAL_TYPE,
  DEV_DEPLOY_STEPS,
  type DevDeployStep,
} from "@synap-core/types/proposals/dev-deploy";

/**
 * The LEGACY stage stamps a dev gate's approval wrote over the session's stage
 * when no playbook stage names the gate. No longer written (W6, finding
 * 9351820d: 242 of 248 stages on the pod were `deploy_approved`): the approval
 * is recorded in `metadata.devLoop` and leaves the stage. Sessions stamped
 * before stay; an agent may not write one (`gate-bypass-floor.ts`) and a step
 * never advances by itself out of one (`advance-if-stage-met.ts`).
 */
export const DEV_GATE_LEGACY_STAGES = {
  [DEV_PLAN_APPROVAL_TYPE]: "plan_approved",
  [DEV_DEPLOY_APPROVAL_TYPE]: "deploy_approved",
} as const;

/**
 * THE ONE RULE for where a session stands once a dev gate is approved.
 *
 * A session that FOLLOWS A STAGED PLAYBOOK whose stage WAITS FOR this gate —
 * `resolveStageGate(stage)` is `{ kind: "awaits", proposalType: <type> }`, the
 * same reader the stage-gate door uses, so the stage that does not hold on
 * entry and the stage approval advances past are the same stage — advances to
 * the stage declared AFTER it (plan → build, ship → done). The playbook's own
 * keys decide; nothing here knows them.
 *
 * Returns `null` when no stage waits for the gate (a stageless session, a
 * playbook that does not declare it, or the gate stage is the last one) — the
 * approval then moves no stage.
 */
export function stageAfterDevGate(
  stages: unknown,
  gateType: string
): string | null {
  if (!Array.isArray(stages)) return null;
  const at = stages.findIndex((stage) => {
    const gate = resolveStageGate(stage);
    return gate?.kind === "awaits" && gate.proposalType === gateType;
  });
  if (at === -1) return null;
  const next = stages[at + 1] as { key?: unknown } | undefined;
  return typeof next?.key === "string" && next.key.trim() ? next.key : null;
}

/**
 * The proposal's `targetType`. The SUBJECT of a dev approval is the SESSION —
 * it is the session that advances, the session the executor stamps, and the
 * session a reviewer wants to open from the proposal. Filing these against a
 * bespoke `dev` target type would have minted a target no navigation table, no
 * object-noun row and no read door knows how to resolve.
 */
export const DEV_APPROVAL_TARGET_TYPE = "focus_session";

/** Both dev approvals name a repo + branch — the code they are about. */
const RepoRefFields = {
  sessionId: z.string().uuid(),
  repo: z
    .string()
    .min(1)
    .max(400)
    .describe("Repository the work happens in (path or slug)."),
  branch: z.string().min(1).max(400),
};

/**
 * `dev.plan_approval` payload — "here is what I intend to do; may I?".
 *
 * `gateCommand` is the verification command the agent will run when it is done
 * (the repo's typecheck/test gate). It is here at PLAN time on purpose: the
 * reviewer approves the plan AND the bar the work will be held to, so the agent
 * cannot pick a weaker gate after the fact.
 */
export const DevPlanApprovalPayloadSchema = z.object({
  ...RepoRefFields,
  planMarkdown: z
    .string()
    .min(1)
    .max(200_000)
    .describe("The plan, as markdown. Rendered verbatim to the reviewer."),
  gateCommand: z
    .string()
    .min(1)
    .max(2_000)
    .describe(
      "The verification command the agent will run before asking to deploy. " +
        "DISCLOSURE ONLY — the pod never executes it."
    ),
});
export type DevPlanApprovalPayload = z.infer<
  typeof DevPlanApprovalPayloadSchema
>;

/**
 * `dev.deploy_approval` payload — "this exact commit passed this exact gate;
 * may I ship it to this host?".
 *
 * `gateReport` is a REFERENCE to the session's `verification_report`, not a
 * fresh claim typed by the agent: `sessionId` + `reportedAt` say which stored
 * report backs the ask, and `passed`/`summary` are the denormalized headline so
 * a phone can render the decision without a second round trip. A reviewer who
 * wants the full report opens the session.
 */
export const DevDeployApprovalPayloadSchema = z.object({
  ...RepoRefFields,
  commitSha: z
    .string()
    .min(7)
    .max(64)
    .regex(/^[0-9a-fA-F]+$/, "commitSha must be a hex git object id"),
  gateReport: z
    .object({
      passed: z.boolean(),
      summary: z.string().max(4_000).optional(),
      command: z.string().max(2_000).optional(),
      reportedAt: z.string().optional(),
      commitSha: z
        .string()
        .max(64)
        .optional()
        .describe("The full commit id the gate ran on."),
      excludes: z
        .object({
          irreversibleData: z.boolean().optional(),
          stableRelease: z.boolean().optional(),
          secretsOrAccess: z.boolean().optional(),
          spending: z.boolean().optional(),
        })
        .optional()
        .describe(
          "Whether shipping it involves each of these. A person's hands-off " +
            "window answers only when all four are declared false."
        ),
    })
    .describe(
      "Headline of the session's stored verification_report — the evidence " +
        "the deploy ask rests on."
    ),
  targetHost: z
    .string()
    .min(1)
    .max(200)
    .describe("Human label of the deploy target, e.g. 'pod-prod (eve)'."),
  deployCommand: z
    .string()
    .min(1)
    .max(2_000)
    .describe(
      "The command the agent will run on approval. DISCLOSURE ONLY — the pod " +
        "never executes it."
    ),
  step: z
    .enum(DEV_DEPLOY_STEPS)
    .optional()
    .describe(
      "What the approval lets ship: 'push' (to a protected branch), 'publish' " +
        "(a package) or 'deploy'. It covers this step only. Optional so older " +
        "callers keep filing; with none, a reader takes the step from " +
        "`deployCommand`."
    ),
});
export type DevDeployApprovalPayload = z.infer<
  typeof DevDeployApprovalPayloadSchema
>;

/** The two dev-approval kinds, keyed by their proposal type. */
export const DEV_APPROVAL_SCHEMAS = {
  [DEV_PLAN_APPROVAL_TYPE]: DevPlanApprovalPayloadSchema,
  [DEV_DEPLOY_APPROVAL_TYPE]: DevDeployApprovalPayloadSchema,
} as const;

export type DevApprovalType = keyof typeof DEV_APPROVAL_SCHEMAS;

/** One-line human summary, so the push notification and the feed row say something. */
function summarize(
  type: DevApprovalType,
  payload: DevPlanApprovalPayload | DevDeployApprovalPayload
): string {
  if (type === DEV_PLAN_APPROVAL_TYPE) {
    return `Approve plan for ${payload.repo} on ${payload.branch}`;
  }
  // The one heading every surface shows ("Push a524c103 to main in …"): it
  // names the step, never "Deploy" for a push to main.
  const deploy = describeDevDeployProposal({
    proposalType: type,
    data: payload,
  });
  if (deploy) return deploy.title;
  const raw = payload as DevDeployApprovalPayload;
  return `Ship ${raw.commitSha.slice(0, 8)} (${raw.branch}) to ${raw.targetHost}`;
}

export interface CreateDevApprovalProposalInput {
  type: DevApprovalType;
  /** Unvalidated payload — parsed here against the type's schema. */
  payload: unknown;
  /** The pod user the proposal is filed for (the human who reviews). */
  userId: string;
  workspaceId?: string | null;
  projectId?: string | null;
  /** Set when an AGENT key filed this, so provenance and the trust scorecard see it. */
  agentUserId?: string | null;
  channelId?: string | null;
  sourceMessageId?: string | null;
}

/**
 * File a dev-loop human gate as a governed proposal.
 *
 * Goes through `createEventBackedProposal` — the same door every other agent
 * write uses — so the `.requested` audit event, the duplicate peek, the
 * `proposal.created` notification (and therefore the phone push + deep link) and
 * the `sessionId` FK all come for free. Filing a bespoke `db.insert(proposals)`
 * here would have produced a row that looks identical in the table and reaches
 * no notification and no session lens.
 *
 * `sessionId` comes from the PAYLOAD, not from an ambient header: a dev approval
 * with no session is meaningless — the executor has nothing to stamp — so the
 * schema makes it required rather than letting it resolve to null.
 */
export async function createDevApprovalProposal(
  input: CreateDevApprovalProposalInput
): Promise<{
  id: string;
  status: string;
  sessionId: string;
  /** Present only while the person's hands-off window runs: its answer. */
  handsOff?: HandsOffOutcome;
}> {
  const schema = DEV_APPROVAL_SCHEMAS[input.type];
  const payload = schema.parse(input.payload) as
    DevPlanApprovalPayload | DevDeployApprovalPayload;

  // Approval stamps the session and advances its stage, as the person. A key
  // limited to spaces may file it only for a session its grant lets it update
  // (`focus_session.update` where the session lives, as the answer doors
  // check), and files it there (issue 314a6554 sibling).
  // Whatever the key, the session is the person's own; any other id is answered
  // "not found".
  const [session] = await db
    .select({
      workspaceId: focusSessions.workspaceId,
      projectId: focusSessions.projectId,
    })
    .from(focusSessions)
    .where(
      and(
        eq(focusSessions.id, payload.sessionId),
        eq(focusSessions.userId, input.userId)
      )
    )
    .limit(1);
  if (!session)
    throw new TRPCError({
      code: "NOT_FOUND",
      message: `Focus session ${payload.sessionId} not found`,
    });
  let workspaceId = input.workspaceId ?? null;
  let projectId = input.projectId ?? null;
  if (isFencedGrant(getRequestGrant())) {
    const denial =
      (await grantWriteDenial({
        subjectType: "focus_session",
        action: "update",
        workspaceId: session.workspaceId ?? null,
        projectId: session.projectId ?? null,
        data: { id: payload.sessionId },
      })) ??
      (input.workspaceId != null &&
      input.workspaceId !== (session.workspaceId ?? null)
        ? "workspaceId must be the session's own space."
        : null);
    if (denial) throw new TRPCError({ code: "FORBIDDEN", message: denial });
    workspaceId = session.workspaceId ?? null;
    projectId = session.projectId ?? null;
  }

  const summary = summarize(input.type, payload);
  const action =
    input.type === DEV_PLAN_APPROVAL_TYPE ? "plan_approval" : "deploy_approval";

  const { proposal, requestedEvent } = await createEventBackedProposal({
    userId: input.userId,
    workspaceId,
    projectId,
    targetType: DEV_APPROVAL_TARGET_TYPE,
    // The session IS the target — see DEV_APPROVAL_TARGET_TYPE.
    targetId: payload.sessionId,
    proposalType: input.type,
    action,
    source: "intelligence",
    summary,
    agentUserId: input.agentUserId ?? null,
    createdBy: input.agentUserId ?? input.userId,
    threadId: input.channelId ?? null,
    sourceMessageId: input.sourceMessageId ?? null,
    sessionId: payload.sessionId,
    data: {
      ...payload,
      // `changeType` is what `derivePresentation` branches on in the clients;
      // stamping the action keeps the dev bodies off the generic update/session
      // fallbacks (a `focus_session` target with no `goal` renders a blank
      // session card — the exact defect the session branch documents).
      changeType: action,
      source: "agent",
      sourceId: input.agentUserId ?? input.userId,
      summary,
    },
  });

  // Only a NEW filing (a repeat of one already waiting has no event): what
  // waited for the person before the window opened keeps waiting for them.
  // Dynamic import: that module reads this one's schema.
  const handsOff =
    input.type === DEV_DEPLOY_APPROVAL_TYPE && requestedEvent
      ? await (
          await import("./hands-off-window.js")
        ).answerByHandsOffWindow({
          proposalId: proposal.id,
          userId: input.userId,
        })
      : null;

  return {
    id: proposal.id,
    status: handsOff?.answered ? ProposalStatus.AUTO_APPROVED : proposal.status,
    sessionId: payload.sessionId,
    ...(handsOff ? { handsOff } : {}),
  };
}
