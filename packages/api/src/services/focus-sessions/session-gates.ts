/**
 * GATE STATE for one session — every gated stage of the session's process and
 * where it stands, plus the one fact a deploying agent needs: which commit a
 * PERSON approved to ship.
 *
 * ── Definition source ──────────────────────────────────────────────────────
 * The stages come from `loadSessionProcess` (the run's frozen
 * `definitionSnapshot` first, the playbook row second) and each gate is read by
 * `resolveStageGate` — the same two doors the stage-gate pause and the agent
 * gate floor use, so this list and the gates that actually hold cannot differ.
 *
 * ── State comes from PROPOSAL ROWS, never from session metadata ────────────
 * Session metadata stamps (`devLoop`, `checkGate`, …) were writable by the
 * agent being gated until the stage-gate-bypass fix, so they are evidence of
 * nothing. A gate's state is the LATEST proposal of its type filed against
 * this session (`targetType: focus_session`, `targetId`: the session — what
 * `openStageGate` and `createDevApprovalProposal` write); a human gate also
 * matches its `data.stageKey`. `decidedByHuman` is the REVIEWER row's
 * `userType`, never the proposal's own payload.
 *
 * Known limit: `reviewedBy` records the human principal of the key that
 * approved. A key whose grant carries the `approve` right on the proposal
 * (`assertMayDecideProposal`) approves AS its person, so a row such a key
 * approved reads `decidedByHuman: true`; a key without that right cannot
 * approve at all.
 */

import {
  type db,
  proposals,
  users,
  focusSessions,
  handsOffWindows,
  and,
  eq,
  desc,
  inArray,
  drizzleSql,
  uuidFromTextSql,
  ProposalStatus,
} from "@synap/database";
import {
  AWAITED_GATE_PROPOSAL_TYPES,
  STAGE_GATE_PROPOSAL_TYPES,
  resolveStageGate,
  stageGateProposalType,
} from "@synap/playbooks";
import { loadSessionProcess } from "@synap/jobs/utils/session-process.js";
import { DEV_DEPLOY_APPROVAL_TYPE } from "../proposals/dev-approval.js";

/** Rows read per session. A session files a handful; the cap only bounds a runaway. */
const GATE_ROWS_CAP = 200;

/** How far back, and how many, of the owner's approved deploys a session reads. */
const OWNER_DEPLOYS_DAYS = 14;
const OWNER_DEPLOYS_CAP = 20;

const GATE_PROPOSAL_TYPES: readonly string[] = [
  ...STAGE_GATE_PROPOSAL_TYPES,
  ...AWAITED_GATE_PROPOSAL_TYPES,
];

/**
 * - `not_reached` — no proposal for this gate exists yet.
 * - `pending` / `approved` / `rejected` — the latest proposal's decision
 *   (`auto_approved` counts as approved, never as decided by a human).
 * - `void` — the latest proposal holds no decision: withdrawn, expired,
 *   reverted, or its approval failed to apply.
 * - `by_criteria` — a CHECK gate: it files no proposal; whether it passes is
 *   the stage's criteria (the packet's `evaluation` section).
 */
export type PacketGateState =
  "not_reached" | "pending" | "approved" | "rejected" | "void" | "by_criteria";

export interface PacketGateItem {
  stageKey: string;
  stageName: string;
  kind: "human" | "check" | "awaits";
  /** The proposal type that decides this gate; `null` for a check gate. */
  proposalType: string | null;
  state: PacketGateState;
  /** The latest proposal for this gate, when one exists. */
  proposalId?: string;
  /** A PERSON approved or rejected it (reviewer row is `userType: human`). */
  decidedByHuman: boolean;
  /** When it was approved or rejected. */
  decidedAt?: string;
  /** A deploy gate's commit (≥ 7 hex chars, may be abbreviated). */
  commitSha?: string;
  /** The stage being left, as the latest proposal recorded it (`data.fromStage`). */
  fromStage?: string;
  /** The latest proposal's own one-line sentence (`data.summary`). */
  summary?: string;
}

/** The newest `dev.deploy_approval` a PERSON approved for this session. */
export interface PacketDeployApproval {
  proposalId: string;
  /** As filed: ≥ 7 hex chars, may be abbreviated — compare by prefix, case-insensitively. */
  commitSha: string;
  branch: string | null;
  repo: string | null;
  targetHost: string | null;
  /** What it lets ship (`DEV_DEPLOY_STEPS`); null when filed without one: read `deployCommand`. */
  step: string | null;
  /** The command the person read on the approval card. */
  deployCommand: string | null;
  approvedAt: string | null;
  /** The session it was approved on; set on `ownerDeploys` entries. */
  sessionId?: string;
}

export type PacketGatesSection =
  | {
      status: "ok";
      /** In the process's stage order. Not capped: one entry per gated stage. */
      items: PacketGateItem[];
      deploy: PacketDeployApproval | null;
      /**
       * Every `dev.deploy_approval` a PERSON approved on ANY session of this
       * session's owner in the last 14 days, newest first (at most 20). An
       * approval belongs to the work and its commit, not to the session or
       * agent that asked (founder, 2026-10-28): a deploy gate accepts a commit
       * any of these covers.
       */
      ownerDeploys: PacketDeployApproval[];
    }
  | { status: "unavailable"; reason: string };

/** One proposal row, projected — only what the derivation reads. */
export interface GateProposalRow {
  id: string;
  proposalType: string;
  status: string;
  stageKey: string | null;
  commitSha: string | null;
  branch: string | null;
  repo: string | null;
  targetHost: string | null;
  step: string | null;
  deployCommand: string | null;
  /** A stage gate's `data.fromStage` and `data.summary`; absent on older rows. */
  fromStage?: string | null;
  summary?: string | null;
  reviewerType: string | null;
  reviewedAt: Date | null;
  updatedAt: Date | null;
}

const iso = (d: Date | string | null | undefined): string | undefined =>
  d ? new Date(d).toISOString() : undefined;

function stateOf(status: string): PacketGateState {
  switch (status) {
    case ProposalStatus.PENDING:
      return "pending";
    case ProposalStatus.APPROVED:
    case ProposalStatus.AUTO_APPROVED:
      return "approved";
    case ProposalStatus.REJECTED:
      return "rejected";
    default:
      return "void";
  }
}

/** A person decided it: approved or rejected (not auto), by a `human` reviewer. */
function humanDecided(row: GateProposalRow): boolean {
  return (
    (row.status === ProposalStatus.APPROVED ||
      row.status === ProposalStatus.REJECTED) &&
    row.reviewerType === "human"
  );
}

/**
 * Pure: the gate list over a stage list and this session's gate proposals,
 * NEWEST FIRST. Exported so the precedence is testable without a database.
 */
export function deriveSessionGates(
  stages: readonly unknown[],
  rowsNewestFirst: readonly GateProposalRow[]
): { items: PacketGateItem[]; deploy: PacketDeployApproval | null } {
  const items: PacketGateItem[] = [];
  for (const stage of stages) {
    const gate = resolveStageGate(stage);
    if (!gate) continue;
    const s = stage as { key?: unknown; name?: unknown };
    if (typeof s.key !== "string" || !s.key) continue;
    const stageKey = s.key;
    const stageName = typeof s.name === "string" && s.name ? s.name : stageKey;
    if (gate.kind === "check") {
      items.push({
        stageKey,
        stageName,
        kind: "check",
        proposalType: null,
        state: "by_criteria",
        decidedByHuman: false,
      });
      continue;
    }
    const proposalType = stageGateProposalType(gate);
    const latest = rowsNewestFirst.find(
      (r) =>
        r.proposalType === proposalType &&
        (gate.kind === "awaits" || r.stageKey === stageKey)
    );
    if (!latest) {
      items.push({
        stageKey,
        stageName,
        kind: gate.kind === "awaits" ? "awaits" : "human",
        proposalType,
        state: "not_reached",
        decidedByHuman: false,
      });
      continue;
    }
    const kind = gate.kind === "awaits" ? "awaits" : "human";
    const state = stateOf(latest.status);
    const decidedAt =
      state === "approved" || state === "rejected"
        ? iso(latest.reviewedAt ?? latest.updatedAt)
        : undefined;
    items.push({
      stageKey,
      stageName,
      kind,
      proposalType,
      state,
      proposalId: latest.id,
      decidedByHuman: humanDecided(latest),
      ...(decidedAt ? { decidedAt } : {}),
      ...(latest.commitSha ? { commitSha: latest.commitSha } : {}),
      ...(latest.fromStage ? { fromStage: latest.fromStage } : {}),
      ...(latest.summary ? { summary: latest.summary } : {}),
    });
  }

  const shipped = rowsNewestFirst.find(
    (r) =>
      r.proposalType === DEV_DEPLOY_APPROVAL_TYPE &&
      r.status === ProposalStatus.APPROVED &&
      r.reviewerType === "human" &&
      !!r.commitSha
  );
  const deploy: PacketDeployApproval | null = shipped
    ? {
        proposalId: shipped.id,
        commitSha: shipped.commitSha!,
        branch: shipped.branch,
        repo: shipped.repo,
        targetHost: shipped.targetHost,
        step: shipped.step,
        deployCommand: shipped.deployCommand,
        approvedAt: iso(shipped.reviewedAt ?? shipped.updatedAt) ?? null,
      }
    : null;
  return { items, deploy };
}

/** This session's gate proposals, newest first, with each reviewer's kind. */
async function readGateProposals(
  database: typeof db,
  sessionId: string
): Promise<GateProposalRow[]> {
  const rows = await database
    .select({
      id: proposals.id,
      proposalType: proposals.proposalType,
      status: proposals.status,
      stageKey: drizzleSql<string | null>`${proposals.data} ->> 'stageKey'`,
      commitSha: drizzleSql<string | null>`${proposals.data} ->> 'commitSha'`,
      branch: drizzleSql<string | null>`${proposals.data} ->> 'branch'`,
      repo: drizzleSql<string | null>`${proposals.data} ->> 'repo'`,
      targetHost: drizzleSql<string | null>`${proposals.data} ->> 'targetHost'`,
      step: drizzleSql<string | null>`${proposals.data} ->> 'step'`,
      deployCommand: drizzleSql<
        string | null
      >`${proposals.data} ->> 'deployCommand'`,
      fromStage: drizzleSql<string | null>`${proposals.data} ->> 'fromStage'`,
      summary: drizzleSql<string | null>`${proposals.data} ->> 'summary'`,
      reviewerType: users.userType,
      reviewedAt: proposals.reviewedAt,
      updatedAt: proposals.updatedAt,
    })
    .from(proposals)
    .leftJoin(users, eq(users.id, proposals.reviewedBy))
    .where(
      and(
        eq(proposals.targetType, "focus_session"),
        eq(proposals.targetId, sessionId),
        inArray(proposals.proposalType, [...GATE_PROPOSAL_TYPES])
      )
    )
    .orderBy(desc(proposals.createdAt))
    .limit(GATE_ROWS_CAP);
  return rows as GateProposalRow[];
}

/**
 * The deploys a PERSON approved on any session `ownerId` owns, newest first.
 * `sessionId` narrows it to one session's own; `commitSha` to the deploys whose
 * commit starts with it (a prefix, like the gate's own match).
 */
async function readOwnerDeploys(
  database: typeof db,
  ownerId: string,
  only: { sessionId?: string; commitSha?: string } = {},
  /**
   * Who answered. `window` = the owner's hands-off window (0595): a different
   * status, no reviewer, and the window must be the owner's and STILL RUN:
   * ending it takes back every answer not shipped yet. The two sets never overlap, and only `person` feeds a person's gate.
   */
  by: "person" | "window" = "person"
): Promise<PacketDeployApproval[]> {
  const rows = await database
    .select({
      id: proposals.id,
      sessionId: proposals.targetId,
      commitSha: drizzleSql<string | null>`${proposals.data} ->> 'commitSha'`,
      branch: drizzleSql<string | null>`${proposals.data} ->> 'branch'`,
      repo: drizzleSql<string | null>`${proposals.data} ->> 'repo'`,
      targetHost: drizzleSql<string | null>`${proposals.data} ->> 'targetHost'`,
      step: drizzleSql<string | null>`${proposals.data} ->> 'step'`,
      deployCommand: drizzleSql<
        string | null
      >`${proposals.data} ->> 'deployCommand'`,
      reviewedAt: proposals.reviewedAt,
      updatedAt: proposals.updatedAt,
    })
    .from(proposals)
    .leftJoin(users, eq(users.id, proposals.reviewedBy))
    .innerJoin(
      focusSessions,
      // By the session's key, never `id::text = target_id`: the text form
      // cannot use the primary key and scanned every session on each packet
      // read (founder's pod, 22 Dec 2026: 40-52 ms; this form 2.1-2.4 ms,
      // same rows). The CASE keeps the cast to session-targeted rows.
      drizzleSql`${focusSessions.id} = CASE WHEN ${proposals.targetType} = 'focus_session' THEN ${proposals.targetId}::uuid END`
    )
    .where(
      and(
        eq(proposals.targetType, "focus_session"),
        eq(proposals.proposalType, DEV_DEPLOY_APPROVAL_TYPE),
        ...(by === "person"
          ? [
              eq(proposals.status, ProposalStatus.APPROVED),
              eq(users.userType, "human"),
            ]
          : [
              eq(proposals.status, ProposalStatus.AUTO_APPROVED),
              drizzleSql`EXISTS (SELECT 1 FROM ${handsOffWindows} WHERE ${handsOffWindows.userId} = ${ownerId} AND ${handsOffWindows.endedAt} IS NULL AND ${handsOffWindows.expiresAt} > now() AND ${handsOffWindows.id} = ${uuidFromTextSql(drizzleSql`${proposals.data} #>> '{handsOff,windowId}'`)})`,
            ]),
        eq(focusSessions.userId, ownerId),
        only.sessionId
          ? eq(focusSessions.id, only.sessionId)
          : drizzleSql`true`,
        only.commitSha
          ? drizzleSql`starts_with(${proposals.data} ->> 'commitSha', ${only.commitSha})`
          : drizzleSql`true`,
        drizzleSql`${proposals.data} ->> 'commitSha' IS NOT NULL`,
        drizzleSql`${proposals.reviewedAt} >= now() - (${OWNER_DEPLOYS_DAYS}::int * interval '1 day')`
      )
    )
    .orderBy(desc(proposals.reviewedAt))
    .limit(OWNER_DEPLOYS_CAP);
  return rows.map((r) => ({
    proposalId: r.id,
    commitSha: r.commitSha!,
    branch: r.branch,
    repo: r.repo,
    targetHost: r.targetHost,
    step: r.step,
    deployCommand: r.deployCommand,
    approvedAt: iso(r.reviewedAt ?? r.updatedAt) ?? null,
    sessionId: r.sessionId,
  }));
}

/**
 * The gates section. Throws on a failed read; the packet makes it `unavailable`.
 * `ownerDeploys` is read only for the session's OWNER (`viewerId === row.userId`): someone
 * seated in this session's room may read the session, never the owner's other sessions.
 */
export async function readSessionGates(
  database: typeof db,
  row: { id: string; playbookId: string | null; userId: string },
  viewerId: string,
  /**
   * `all` (default, today's read): every deploy a person approved on any of the
   * owner's sessions. `own`: only this session's (the lean read; the others
   * are one call away through {@link readDeployGate}).
   */
  ownerDeploysScope: "all" | "own" = "all"
): Promise<{
  items: PacketGateItem[];
  deploy: PacketDeployApproval | null;
  ownerDeploys: PacketDeployApproval[];
}> {
  const [sessionProcess, rows, ownerDeploys] = await Promise.all([
    loadSessionProcess({ sessionId: row.id, playbookId: row.playbookId }),
    readGateProposals(database, row.id),
    viewerId === row.userId
      ? readOwnerDeploys(
          database,
          row.userId,
          ownerDeploysScope === "own" ? { sessionId: row.id } : {}
        )
      : Promise.resolve([]),
  ]);
  return {
    ...deriveSessionGates(sessionProcess?.stages ?? [], rows),
    ownerDeploys,
  };
}

/**
 * THE gate read for deploys, keyed by commit: "is commit X approved to ship by
 * a person?" across ALL of the owner's sessions, without the whole session
 * packet. Owner only, like `ownerDeploys` (a room member never reads the
 * owner's other sessions). Throws on a failed read.
 */
export async function readDeployGate(
  database: typeof db,
  row: { id: string; userId: string },
  viewerId: string,
  only: { commitSha?: string } = {}
): Promise<PacketDeployApproval[]> {
  if (viewerId !== row.userId) return [];
  return readOwnerDeploys(database, row.userId, only);
}

/**
 * The deploys the owner's HANDS-OFF WINDOW answered (0595), apart from the
 * person's on purpose: a gate that asks for a person's approval must not read
 * these, and one that accepts a window's answer opts in by reading them. Empty
 * once the window ended or expired. Same owner floor and same bounds as {@link readDeployGate}.
 */
export async function readWindowDeploys(
  database: typeof db,
  row: { id: string; userId: string },
  viewerId: string,
  only: { commitSha?: string } = {}
): Promise<PacketDeployApproval[]> {
  if (viewerId !== row.userId) return [];
  return readOwnerDeploys(database, row.userId, only, "window");
}
