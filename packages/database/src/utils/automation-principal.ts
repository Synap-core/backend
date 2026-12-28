/**
 * WHOSE RIGHTS judge an automation run's writes — the ONE resolver
 * (finding 97b7ecb9, founder principle: "An agent can never be an owner. The
 * user who owns the agent is the owner of every object. The agent is only the
 * actor.").
 *
 * An automation is OWNED by a person (`created_by`, `ownerAndActor`) and may
 * have been WRITTEN by an agent (`agent_user_id`, the actor). Its run always
 * executes for the owner and RBAC is always the owner's
 * (`checkAutomationWriteOrPropose`). What this decides is which governance
 * ladder judges each write:
 *
 *  - a person's own automation (no agent): the owner, as today;
 *  - an agent's automation whose EXACT definition the owner approved
 *    (`approved_by_user_id` = the owner, a person, and
 *    `approved_definition_hash` = the hash of the flow this run walks), run
 *    with no agent asking for it and no agent producing its trigger: the
 *    OWNER. The person's approval is the consent; the run can never exceed
 *    the owner's own rights (RBAC is the owner's), and the agent stays the
 *    actor on everything it records;
 *  - anything else (never approved, approved by someone who is not its owner,
 *    edited since the approval, asked for by an agent, fired by an agent's
 *    event): the AGENT's ladder, exactly as before 0466.
 *
 * ONE EXCEPTION to "a person's own automation: the owner, as today" (founder,
 * 27 Dec 2026, session dacc0961): an automation stamped
 * `metadata.governance.forceProposeWrites: true` (`automationAsksFirst`) asks
 * first even for its owner. The stamp changes no principal here; the two doors
 * that judge a run's writes read it (`decideAutomationWrite`, the capability
 * gate's owner bypass). Absent or false: exactly as before.
 *
 * Every reader of an automation's agent for governance goes through here
 * (tripwire `automation-principal-one-door`), so a run cannot be judged two
 * ways. A failed read throws: it never folds into "the owner".
 */
import { createHash } from "node:crypto";
import { inArray } from "drizzle-orm";
import { users } from "../schema/index.js";
import { stableStringify } from "./stable-stringify.js";

/** What a person approves when they approve an automation. */
export interface AutomationDefinitionContent {
  flowDefinition: unknown;
  triggerType: string;
  triggerConfig: unknown;
  workspaceId: string | null | undefined;
}

/**
 * The content hash of an automation's definition: sha256 over the key-sorted
 * JSON (`stableStringify`, the normalization the proposal dedup hash uses) of
 * the flow, the trigger type, the trigger config and the space. Nothing is
 * stripped: every stored field of a flow steers what runs, so an extra field
 * can only make a hash stale (the agent's rules again), never make it match.
 * The full digest, not a 12-hex version label: an agent that could find two
 * flows with one short hash could get the benign one approved and run the
 * other as its owner.
 */
export function automationDefinitionHash(
  def: AutomationDefinitionContent
): string {
  const content = {
    flowDefinition: def.flowDefinition ?? null,
    triggerType: def.triggerType,
    triggerConfig: def.triggerConfig ?? {},
    workspaceId: def.workspaceId ?? null,
  };
  return `sha256:${createHash("sha256").update(stableStringify(content)).digest("hex")}`;
}

/**
 * The stored approval is the OWNER's and still matches the stored definition:
 * what an owner's later save (the update door) or a move (`moveToSpace`) may
 * carry forward. Anything else is left to lapse, never re-stamped.
 */
export function automationApprovalHolds(
  row: AutomationDefinitionContent & {
    createdBy: string;
    approvedByUserId: string | null;
    approvedDefinitionHash: string | null;
  }
): boolean {
  return (
    row.approvedByUserId === row.createdBy &&
    row.approvedDefinitionHash !== null &&
    row.approvedDefinitionHash ===
      automationDefinitionHash({
        flowDefinition: row.flowDefinition,
        triggerType: row.triggerType,
        triggerConfig: row.triggerConfig,
        workspaceId: row.workspaceId,
      })
  );
}

/** The automation columns the resolver reads. */
export interface AutomationPrincipalRow {
  createdBy: string;
  agentUserId: string | null;
  approvedByUserId: string | null;
  approvedDefinitionHash: string | null;
  triggerType: string;
  triggerConfig: unknown;
  workspaceId: string | null;
}

export type AutomationPrincipalBasis = "person" | "owner-approved" | "agent";

export interface AutomationPrincipal {
  /** The person the run is for: RBAC and the proposal floor. */
  ownerId: string;
  /** The agent whose ladder judges the run's writes; null = the owner's. */
  governedAgentUserId: string | null;
  /** The agent that wrote the automation: attribution only, never governance. */
  authorAgentUserId: string | null;
  /** The causal-chain producer the governance gate still checks. */
  producerAgentUserId: string | null;
  basis: AutomationPrincipalBasis;
  /** Why an agent's automation stays under its agent's rules. */
  reason?: string;
}

export interface ResolveAutomationPrincipalInput {
  automation: AutomationPrincipalRow;
  /** The flow this run walks. */
  flowDefinition: unknown;
  /** The run's stamped snapshot, when it already has one. */
  snapshotFlowDefinition?: unknown;
  /** The actor whose event fired this run (the trigger matcher's producer). */
  chainProducerAgentUserId?: string | null;
  /** An agent asked for this run (`automations.trigger`, or a parent flow
   *  judged under an agent's rules). Never from a client field. */
  requestedByAgentUserId?: string | null;
}

export async function resolveAutomationPrincipal(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- any drizzle handle (db / tx)
  database: any,
  input: ResolveAutomationPrincipalInput
): Promise<AutomationPrincipal> {
  const { automation } = input;
  const ownerId = automation.createdBy;
  const author = automation.agentUserId ?? null;
  const chain = input.chainProducerAgentUserId || null;
  // The automation's own agent producing its trigger is not a deputy.
  const producer = chain && chain !== author ? chain : null;

  if (!author) {
    return {
      ownerId,
      governedAgentUserId: null,
      authorAgentUserId: null,
      producerAgentUserId: producer,
      basis: "person",
    };
  }
  const asAgent = (reason: string): AutomationPrincipal => ({
    ownerId,
    governedAgentUserId: author,
    authorAgentUserId: author,
    producerAgentUserId: producer,
    basis: "agent",
    reason,
  });

  const approvedBy = automation.approvedByUserId;
  const approvedHash = automation.approvedDefinitionHash;
  if (!approvedBy || !approvedHash) return asAgent("not-approved");
  if (approvedBy !== ownerId) return asAgent("approver-not-owner");
  if (input.requestedByAgentUserId) return asAgent("agent-requested");
  if (chain === author) return asAgent("agent-produced");

  const content = {
    triggerType: automation.triggerType,
    triggerConfig: automation.triggerConfig,
    workspaceId: automation.workspaceId,
  };
  if (
    automationDefinitionHash({
      ...content,
      flowDefinition: input.flowDefinition,
    }) !== approvedHash
  ) {
    return asAgent("changed-since-approval");
  }
  if (
    input.snapshotFlowDefinition !== undefined &&
    input.snapshotFlowDefinition !== null &&
    automationDefinitionHash({
      ...content,
      flowDefinition: input.snapshotFlowDefinition,
    }) !== approvedHash
  ) {
    return asAgent("changed-since-approval");
  }

  // The approver must be a person, and an agent producing the trigger keeps
  // the agent's rules. One read; a failed read throws.
  const ids = chain ? [approvedBy, chain] : [approvedBy];
  const rows = (await database
    .select({ id: users.id, userType: users.userType })
    .from(users)
    .where(inArray(users.id, ids))) as Array<{
    id: string;
    userType: string | null;
  }>;
  const typeOf = new Map(rows.map((r) => [r.id, r.userType]));
  if (!typeOf.has(approvedBy) || typeOf.get(approvedBy) === "agent") {
    return asAgent("approver-not-a-person");
  }
  if (chain && typeOf.get(chain) === "agent") {
    return asAgent("agent-produced");
  }

  return {
    ownerId,
    governedAgentUserId: null,
    authorAgentUserId: author,
    producerAgentUserId: producer,
    basis: "owner-approved",
  };
}

/**
 * The ONE reader of the stamp that makes an automation's writes ask first even
 * for its owner (founder, 27 Dec 2026, session dacc0961): the same key the
 * playbook run stamps onto its session (`metadata.governance.forceProposeWrites`).
 * Only a real `true` counts. Read by `decideAutomationWrite` (entity writes) and
 * handed to the capability gate through the run (`automationRun.asksFirst`).
 */
export function automationAsksFirst(metadata: unknown): boolean {
  const governance = (metadata as { governance?: unknown } | null | undefined)
    ?.governance as { forceProposeWrites?: unknown } | null | undefined;
  return governance?.forceProposeWrites === true;
}
