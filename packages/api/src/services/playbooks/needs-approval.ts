/**
 * WHAT AN APPROVAL WRITES FROM A PLAYBOOK'S NEEDS (plan D "approval rights",
 * PR2; pod document 7684aee5 section D; founder answers of 17 Dec 2026 and the
 * D2 answer of 19 Dec 2026).
 *
 * Approving a playbook (the person's `governanceRules.create` naming it at a
 * version) also writes, from the ONE derivation (`needsOf`), one `auto`
 * `governance_rules` row per verb its runs need: `capability` × the verb id ×
 * the playbook at that version × the person's agents. The rows go through the
 * same store and writer as every other approval row (`governanceRules.create`
 * inserts them in its own transaction); nothing here is a second store.
 *
 * BELOW THE FLOORS: a row only names a verb. A verb a rule may never widen
 * (`actionsMayRunOnTheirOwn`: a public post, `metadata.proposeOnly`) is never
 * written, and an outward verb (its intent's effect is not `read`, none, or
 * unreadable: fail closed, the capability gate's own `isOutward`) is written
 * only when the person ticked it BY NAME on the approval. Both keep asking
 * each time.
 *
 * A CHANGED MANIFEST RE-ASKS: every row is pinned to the version; an edit that
 * bumps it leaves the rows matching nothing, so the new version asks until it
 * is approved again, and that approval says what changed (`diffNeeds`, against
 * the verbs the earlier approval covered). Approving again replaces the earlier
 * rows in the same transaction.
 *
 * The resolver reads these rows for the run they name: a capability run in a
 * session whose playbook run executed that playbook at that version, for the
 * person who approved it, may use the verb without asking
 * (`scoreRuleTarget`, `runRuleSubject` in the capability gate). Nowhere else.
 */
import {
  and,
  capabilityIntents,
  eq,
  getDb,
  governanceRules,
  inArray,
  like,
  NEEDS_APPROVAL_CREATED_BY_PREFIX,
  type db,
} from "@synap/database";
import { seedHostRules } from "@synap/database/agent-governance";
import type { NewGovernanceRule } from "@synap/database/schema";
import { activeRulePredicate } from "../../utils/governance-rule-reads.js";
import { getLinksFor } from "../links/links-service.js";
import { actionsMayRunOnTheirOwn } from "../governance/action-mode.js";
import { readSpaceNeedBindings } from "../needs/space-needs.js";
import { diffNeeds, needsOf, type NeedsManifest } from "./needs-manifest.js";
import { defaultDeps } from "./run-tool-profile.js";

/** `revoked_reason` of needs rows a newer approval, or the approval's revoke, took back. */
export const NEEDS_RULES_REVOKED = "needs_approval_ended";

/** The pod handle or a transaction on it. */
type Tx = Pick<typeof db, "select" | "insert" | "update">;

/** Why a verb of the manifest got no row: it asks each time. */
export type AsksEachTimeReason = "outward" | "always_asks";

export interface NeedsApprovalPlan {
  /** The playbook and version the rows are pinned to. */
  playbookId: string;
  version: number;
  workspaceId: string | null;
  /** The verbs that get an `auto` row (sorted). */
  allowed: string[];
  /** The verbs that keep asking each time, and why (sorted). */
  asksEachTime: Array<{ verbId: string; reason: AsksEachTimeReason }>;
  /** What the manifest holds that the earlier approval did not cover; null on a first approval. */
  changed: ReturnType<typeof diffNeeds> | null;
  /** What it declares that nothing on this pod serves: never granted. */
  unresolved: NeedsManifest["unresolved"];
}

/**
 * THE decision, pure: which verbs of a manifest get a row. `outward` and
 * `mayRunOnItsOwn` are the caller's reads; a verb missing from
 * `mayRunOnItsOwn` is read as "may not" (fail closed).
 */
export function planNeedsRules(input: {
  manifest: Pick<NeedsManifest, "verbIds" | "unresolved">;
  outward: ReadonlySet<string>;
  mayRunOnItsOwn: ReadonlyMap<string, boolean>;
  /** The outward verbs the person ticked by name. */
  ticked: readonly string[];
}): Pick<NeedsApprovalPlan, "allowed" | "asksEachTime"> {
  const ticked = new Set(input.ticked);
  const allowed: string[] = [];
  const asksEachTime: NeedsApprovalPlan["asksEachTime"] = [];
  for (const verbId of input.manifest.verbIds) {
    if (input.mayRunOnItsOwn.get(verbId) !== true) {
      asksEachTime.push({ verbId, reason: "always_asks" });
    } else if (input.outward.has(verbId) && !ticked.has(verbId)) {
      asksEachTime.push({ verbId, reason: "outward" });
    } else {
      allowed.push(verbId);
    }
  }
  return { allowed, asksEachTime };
}

/** The `auto` rows of a plan: the person's agents, this playbook at this version. */
export function needsRuleRows(
  plan: Pick<
    NeedsApprovalPlan,
    "playbookId" | "version" | "workspaceId" | "allowed"
  >,
  ownerUserId: string
): NewGovernanceRule[] {
  return plan.allowed.map((verbId) => ({
    principalKind: "any" as const,
    agentUserId: null,
    principalClass: null,
    scopeKind: plan.workspaceId ? ("workspace" as const) : ("pod" as const),
    workspaceId: plan.workspaceId,
    targetKind: "capability" as const,
    targetPattern: verbId,
    targetProfile: null,
    targetSubjectId: plan.playbookId,
    targetSubjectVersion: plan.version,
    principalOwnerId: ownerUserId,
    verdict: "auto" as const,
    createdBy: `${NEEDS_APPROVAL_CREATED_BY_PREFIX}${ownerUserId}`,
    expiresAt: null,
  }));
}

/** The person's active needs rows for one playbook, any version. */
function needsRulesWhere(playbookId: string, ownerUserId: string) {
  return and(
    activeRulePredicate(),
    eq(governanceRules.targetKind, "capability"),
    eq(governanceRules.targetSubjectId, playbookId),
    eq(governanceRules.principalOwnerId, ownerUserId),
    like(governanceRules.createdBy, `${NEEDS_APPROVAL_CREATED_BY_PREFIX}%`)
  );
}

/** The verbs an earlier approval of this playbook covered (active rows, any version). */
async function readApprovedVerbs(
  playbookId: string,
  ownerUserId: string
): Promise<string[] | null> {
  const handle = await getDb();
  const rows = (await handle
    .select({ verb: governanceRules.targetPattern })
    .from(governanceRules)
    .where(needsRulesWhere(playbookId, ownerUserId))) as Array<{
    verb: string;
  }>;
  return rows.length > 0 ? rows.map((r) => r.verb).sort() : null;
}

/** Verbs whose intent's effect is not `read`, none, or unreadable: outward (fail closed). */
async function readOutwardVerbs(
  verbIds: readonly string[],
  capabilities: ReadonlyArray<{
    verbs?: ReadonlyArray<{ id: string; intent?: string | null }>;
  }>
): Promise<Set<string>> {
  const intentOf = new Map<string, string | null>();
  for (const c of capabilities) {
    for (const v of c.verbs ?? []) intentOf.set(v.id, v.intent ?? null);
  }
  const slugs = [
    ...new Set(
      verbIds.flatMap((id) => {
        const intent = intentOf.get(id);
        return intent ? [intent] : [];
      })
    ),
  ];
  const handle = await getDb();
  const effects = new Map<string, string>();
  if (slugs.length > 0) {
    const rows = (await handle
      .select({
        slug: capabilityIntents.slug,
        effect: capabilityIntents.effect,
      })
      .from(capabilityIntents)
      .where(inArray(capabilityIntents.slug, slugs))) as Array<{
      slug: string;
      effect: string;
    }>;
    for (const r of rows) effects.set(r.slug, r.effect);
  }
  return new Set(
    verbIds.filter((id) => {
      const intent = intentOf.get(id);
      return !intent || effects.get(intent) !== "read";
    })
  );
}

/**
 * Read everything the approval writes from, BEFORE anything is written. THROWS
 * when a read fails: an approval that cannot say what it covers must not look
 * like one that covers nothing.
 */
export async function planPlaybookNeedsApproval(input: {
  playbookId: string;
  userId: string;
  ticked: readonly string[];
}): Promise<NeedsApprovalPlan> {
  const handle = await getDb();
  const playbook = await handle.query.playbooks.findFirst({
    where: (t, { eq: is }) => is(t.id, input.playbookId),
    columns: {
      version: true,
      workspaceId: true,
      executor: true,
      tools: true,
      stages: true,
    },
  });
  if (!playbook) throw new Error(`no playbook ${input.playbookId}`);
  const [registry, needBindings, links, approved] = await Promise.all([
    defaultDeps.readRegistry({
      workspaceId: playbook.workspaceId,
      userId: input.userId,
    }),
    playbook.workspaceId
      ? readSpaceNeedBindings(playbook.workspaceId)
      : (new Map() as Awaited<ReturnType<typeof readSpaceNeedBindings>>),
    getLinksFor(input.userId, "playbook", input.playbookId),
    readApprovedVerbs(input.playbookId, input.userId),
  ]);
  const manifest = needsOf(playbook, {
    registry,
    needBindings,
    grants: links
      .filter((l) => l.linkType === "grants" && l.fromType === "playbook")
      .map((l) => ({ toType: l.toType, toId: l.toId })),
  });
  const [outward, mayRunOnItsOwn] = await Promise.all([
    readOutwardVerbs(manifest.verbIds, registry.capabilities),
    actionsMayRunOnTheirOwn(manifest.verbIds),
  ]);
  const decided = planNeedsRules({
    manifest,
    outward,
    mayRunOnItsOwn,
    ticked: input.ticked,
  });
  return {
    playbookId: input.playbookId,
    version: playbook.version,
    workspaceId: playbook.workspaceId,
    ...decided,
    changed: approved
      ? diffNeeds(
          { permissions: [], verbIds: approved },
          { permissions: [], verbIds: manifest.verbIds }
        )
      : null,
    unresolved: manifest.unresolved,
  };
}

/**
 * Take back the person's needs rows for one playbook (a newer approval
 * replaces them; revoking its approval ends them). Rows are for any agent, so no host seed carries them.
 */
export async function revokeNeedsRules(
  tx: Tx,
  playbookId: string,
  ownerUserId: string
): Promise<void> {
  await tx
    .update(governanceRules)
    .set({ revokedAt: new Date(), revokedReason: NEEDS_RULES_REVOKED })
    .where(needsRulesWhere(playbookId, ownerUserId));
}

/**
 * Write a plan's rows in the caller's transaction: the earlier ones are taken
 * back first, so a reader never sees both versions' rows.
 */
export async function writeNeedsRules(
  tx: Tx,
  plan: NeedsApprovalPlan,
  ownerUserId: string
): Promise<void> {
  await revokeNeedsRules(tx, plan.playbookId, ownerUserId);
  const rows = needsRuleRows(plan, ownerUserId);
  if (rows.length === 0) return;
  const written = await tx.insert(governanceRules).values(rows).returning();
  await seedHostRules(tx, written);
}
