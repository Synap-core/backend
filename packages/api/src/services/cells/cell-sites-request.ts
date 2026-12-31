/**
 * AN AGENT SAYS WHICH WEBSITES ITS CELL NEEDS; A PERSON ALLOWS THEM (founder,
 * 31 Dec 2026). The agent declares `sites` when it defines the cell. The cell
 * is made without them, as the pod's settings say, and the frame keeps
 * blocking them until a person says yes:
 *   - a cell that itself waits for review carries them in that proposal
 *     (`stampCellDefinePayload`), so one yes covers both;
 *   - a cell made at once files ONE `cell/allow_sites` request
 *     ({@link requestCellSites}), which no rule, grant or optimistic pod
 *     answers (`HUMAN_GATE_EVENT_KEYS`).
 *
 * Every yes is a person's, signed in to pod admin in a browser
 * ({@link assertPodAdminPerson}), an owner or admin of the cell's space, and
 * goes through `resolveCellSites`: tied to exactly this source with exactly
 * this list. New code from an agent loses its sites (`sitesAsWritten`), so it
 * asks again for the whole list.
 *
 * A NO HOLDS: only an open request stands in place of the cell. Once a person
 * declined, or took a site back, the cell is drawn with that site blocked and
 * the page offers it quietly ({@link CellSitesView.proposalId} null).
 */
import { TRPCError } from "@trpc/server";
import {
  and,
  desc,
  drizzleSql,
  eq,
  endedByNoPersonSet,
  getDb,
  inArray,
  isNull,
  proposals,
  ProposalStatus,
  transitionProposal,
  widgetDefinitionVersions,
} from "@synap/database";
import { widgetDefinitions } from "@synap/database/schema";
import { cellOutsideOrigins } from "@synap-core/types/renderables";
import { openLink } from "../../utils/deep-links.js";
import { settleSupersededProposals } from "../proposals/settle-superseded.js";
import { cellContentFingerprint } from "./cell-content-fingerprint.js";
import { keepsItsSites } from "./cell-keeps-sites.js";
import { cellLiveRefusal } from "./cell-live-authority.js";
import { MAX_CELL_SITES } from "./cell-site-rules.js";
import { resolveCellSites } from "./cell-sites.js";
import { cellSitesNote } from "./cell-sites-note.js";
import {
  emitCellWritten,
  writeSitesOnly,
  type DefinedCell,
} from "./define-cell.js";
import type { DbOrTx } from "./place-cell-on-view.js";

/** The proposal type: `cell/allow_sites`. */
export const ALLOW_SITES = "allow_sites" as const;

const nameOf = (site: string) => site.replace(/^\w+:\/\//, "");
const union = (a: readonly string[], b: readonly string[]) => [
  ...new Set([...a, ...b]),
];

/** The cell a request or a change is about, as stored now. */
async function readCell(
  db: DbOrTx,
  at: { id: string } | { typeKey: string; workspaceId: string | null },
  lock = false
) {
  const query = db
    .select({
      id: widgetDefinitions.id,
      typeKey: widgetDefinitions.typeKey,
      workspaceId: widgetDefinitions.workspaceId,
      name: widgetDefinitions.name,
      description: widgetDefinitions.description,
      rendererType: widgetDefinitions.rendererType,
      rendererSource: widgetDefinitions.rendererSource,
      deps: widgetDefinitions.deps,
      reads: widgetDefinitions.reads,
      externalHosts: widgetDefinitions.externalHosts,
    })
    .from(widgetDefinitions)
    .where(
      and(
        eq(widgetDefinitions.isActive, true),
        "id" in at
          ? eq(widgetDefinitions.id, at.id)
          : and(
              eq(widgetDefinitions.typeKey, at.typeKey),
              at.workspaceId
                ? eq(widgetDefinitions.workspaceId, at.workspaceId)
                : isNull(widgetDefinitions.workspaceId)
            )
      )
    )
    .limit(1);
  const [row] = lock ? await query.for("update") : await query;
  return row;
}

/** What the author is told about the sites it asked for. */
export interface CellSitesRequested {
  status: "proposed" | "not_asked";
  sites: string[];
  message: string;
  proposalId?: string;
  reviewUrl?: string;
}

/**
 * Ask the person for the sites a cell just made still needs, or undefined when
 * it may already reach them all. `asked` was read by `readAskedSites`. The cell
 * is already made, so a refusal here is an answer, never a throw.
 */
export async function requestCellSites(input: {
  cellId: string;
  asked: readonly string[];
  userId: string;
  agentUserId?: string | null;
  reasoning?: string;
}): Promise<CellSitesRequested | undefined> {
  if (input.asked.length === 0) return undefined;
  const db = await getDb();
  const cell = await readCell(db, { id: input.cellId });
  if (!cell?.rendererSource || !cell.rendererType) return undefined;
  const allowed = cell.externalHosts ?? [];
  const sites = union(allowed, input.asked);
  const added = sites.filter((s) => !allowed.includes(s));
  if (added.length === 0) return undefined;
  const notAsked = (why: string): CellSitesRequested => ({
    status: "not_asked",
    sites: added,
    message: `The cell is made, but it reaches none of the new websites: ${why}`,
  });
  if (sites.length > MAX_CELL_SITES) {
    return notAsked(
      `it would reach ${sites.length}; ${MAX_CELL_SITES} is the most.`
    );
  }
  const contentSha256 = siteYesFingerprint(cell, sites);
  const proposed = (id: string, reviewUrl?: string): CellSitesRequested => ({
    status: "proposed",
    sites: added,
    proposalId: id,
    reviewUrl: reviewUrl ?? openLink(id),
    message: `The cell is made. It cannot reach ${added.map(nameOf).join(", ")} until the person allows it: give them the reviewUrl, do not retry.`,
  });

  // One open request per cell: the same ask is reused, one about other code,
  // other reads or another list is moot (its yes would be refused) and ends here.
  const pending = await pendingRequests(db, cell.id);
  const same = pending.find((p) => p.contentSha256 === contentSha256);
  const moot = pending.filter((p) => p !== same).map((p) => p.id);
  if (moot.length > 0) {
    await transitionProposal(db, {
      to: ProposalStatus.WITHDRAWN,
      from: [ProposalStatus.PENDING],
      ended: { reason: "request_changed" },
      reason: "The cell, or the websites it needs, changed",
      set: { ...endedByNoPersonSet(), updatedAt: new Date() },
      where: inArray(proposals.id, moot),
    });
    // The queue drops them. (This request never carries a file.)
    await settleSupersededProposals(
      moot.map((id) => ({ id, workspaceId: cell.workspaceId, data: null })),
      input.userId
    );
  }
  if (same) return proposed(same.id);
  const refused = await sitesRefusedForThisCode(db, cell);
  if (added.every((s) => refused.has(s)) && refused.size < 0) {
    return notAsked(
      `a person already said no to ${added.map(nameOf).join(", ")} for this code. They can allow it on the cell's page: do not ask again.`
    );
  }

  const { checkPermissionOrPropose } =
    await import("../../utils/permission-check.js");
  const agentUserId = input.agentUserId ?? undefined;
  const perm = await checkPermissionOrPropose({
    userId: input.userId,
    agentUserId,
    workspaceId: cell.workspaceId,
    subjectType: "cell",
    action: ALLOW_SITES,
    source: agentUserId ? "intelligence" : "api",
    // Never applied here: an agent is forced to ask, and a person's own key
    // asks its person, who says yes in a browser.
    ...(agentUserId ? { forcePropose: true } : { personRequestsReview: true }),
    data: {
      id: cell.id,
      typeKey: cell.typeKey,
      workspaceId: cell.workspaceId,
      name: cell.name,
      sites,
      newSites: added,
      sitesNote: await cellSitesNote(cell.reads, cell.workspaceId),
      contentSha256,
    },
    ...(input.reasoning ? { reasoning: input.reasoning } : {}),
  });
  if ("denied" in perm && perm.denied) return notAsked(perm.reason);
  if ("proposalId" in perm && perm.proposalId) {
    return proposed(perm.proposalId, perm.reviewUrl);
  }
  // The floor always asks; an answer that applies would be a broken floor.
  throw new Error("cell/allow_sites was neither proposed nor denied");
}

/**
 * A NO HOLDS: the websites a person declined, or took back, for exactly the code
 * and reads the cell has now. Other code, or a site not among them, may be asked
 * about again.
 */
async function sitesRefusedForThisCode(
  db: DbOrTx,
  cell: NonNullable<Awaited<ReturnType<typeof readCell>>>
): Promise<Set<string>> {
  const refused = new Set<string>();
  const inner = drizzleSql`coalesce(${proposals.data} -> 'data', ${proposals.data})`;
  const declined = await db
    .select({
      sites: drizzleSql<unknown>`${inner} -> 'sites'`,
      contentSha256: drizzleSql<string | null>`${inner} ->> 'contentSha256'`,
    })
    .from(proposals)
    .where(
      and(
        eq(proposals.targetType, "cell"),
        eq(proposals.proposalType, ALLOW_SITES),
        eq(proposals.targetId, cell.id),
        eq(proposals.status, ProposalStatus.REJECTED)
      )
    )
    .orderBy(desc(proposals.createdAt))
    .limit(20);
  for (const row of declined) {
    const { sites } = askOf({ sites: row.sites });
    // The same list on the code as it is now: then it was about this code.
    if (row.contentSha256 === siteYesFingerprint(cell, sites)) {
      for (const site of sites) refused.add(site);
    }
  }
  // Taken back: what the cell had while it was this same code, up to now.
  const kept = await db
    .select({ definition: widgetDefinitionVersions.definition })
    .from(widgetDefinitionVersions)
    .where(
      and(
        eq(widgetDefinitionVersions.widgetDefinitionId, cell.id),
        eq(widgetDefinitionVersions.draft, false)
      )
    )
    .orderBy(desc(widgetDefinitionVersions.version))
    .limit(10);
  for (const { definition } of kept) {
    const was = {
      rendererSource: (definition.rendererSource as string | null) ?? null,
      deps: definition.deps,
      reads: definition.reads,
    };
    if (!keepsItsSites(was, cell)) break;
    for (const site of askOf({ sites: definition.externalHosts }).sites) {
      refused.add(site);
    }
  }
  return refused;
}

/** What a yes to `sites` names, on the cell as it is stored. */
function siteYesFingerprint(
  cell: NonNullable<Awaited<ReturnType<typeof readCell>>>,
  sites: readonly string[]
): string {
  return cellContentFingerprint({
    rendererType: cell.rendererType ?? "frame",
    rendererSource: cell.rendererSource ?? "",
    deps: cell.deps,
    externalHosts: sites,
    reads: cell.reads,
  });
}

/** The open requests about one cell, newest first. */
async function pendingRequests(db: DbOrTx, cellId: string) {
  const rows = await db
    .select({
      id: proposals.id,
      // One key of the payload, never the whole of it (nested or flat, `askOf`).
      contentSha256: drizzleSql<
        string | null
      >`coalesce(${proposals.data} -> 'data', ${proposals.data}) ->> 'contentSha256'`,
    })
    .from(proposals)
    .where(
      and(
        eq(proposals.targetType, "cell"),
        eq(proposals.proposalType, ALLOW_SITES),
        eq(proposals.targetId, cellId),
        eq(proposals.status, ProposalStatus.PENDING)
      )
    )
    .orderBy(desc(proposals.createdAt));
  return rows;
}

/** What a stored request asks for (the gate keeps the door's payload under `data`). */
function askOf(stored: unknown): {
  sites: string[];
  contentSha256: string | undefined;
} {
  const top = (stored ?? {}) as Record<string, unknown>;
  const inner = (
    top.data && typeof top.data === "object" ? top.data : top
  ) as Record<string, unknown>;
  return {
    sites: Array.isArray(inner.sites)
      ? inner.sites.filter((s): s is string => typeof s === "string")
      : [],
    contentSha256:
      typeof inner.contentSha256 === "string" ? inner.contentSha256 : undefined,
  };
}

/**
 * Write the websites a cell may reach, as a person: the list alone, never the
 * cell (`writeSitesOnly`), so its trust stays. The row is locked, so the code
 * the yes is about is the code that is there.
 *
 *   - taking sites back (`sites` within what it reaches today) needs no second
 *     step and always works;
 *   - allowing one goes through `resolveCellSites`, which refuses anything but
 *     the exact list and code the fingerprint names (`CellSitesError`).
 *
 * The caller asserts the person first ({@link assertPodAdminPerson}).
 */
export async function setCellSites(input: {
  at: { id: string } | { typeKey: string; workspaceId: string | null };
  sites: readonly string[];
  approvedContentSha256: string | undefined;
  userId: string;
  proposalId?: string;
}): Promise<Pick<DefinedCell, "id" | "typeKey" | "changeType">> {
  const db = await getDb();
  const { cell, workspaceId } = await db.transaction(async (tx) => {
    const row = await readCell(tx, input.at, true);
    if (!row?.rendererSource || !row.rendererType) {
      throw new TRPCError({
        code: "NOT_FOUND",
        message: "This cell is gone. Nothing was changed.",
      });
    }
    const refused = await cellLiveRefusal(input.userId, row.workspaceId);
    if (refused) {
      throw new TRPCError({
        code: "FORBIDDEN",
        message: row.workspaceId
          ? "Only an owner or admin of this space can choose which websites a cell reaches. Nothing was changed."
          : "Only a pod admin can choose which websites a pod-wide cell reaches. Nothing was changed.",
        cause: { reasonCode: refused.code },
      });
    }
    const stored = row.externalHosts ?? [];
    const takesBack = input.sites.every((s) => stored.includes(s));
    // A request whose sites were all allowed meanwhile takes none back.
    if (!takesBack || !input.proposalId) {
      const sites = takesBack
        ? stored.filter((s) => input.sites.includes(s))
        : (resolveCellSites({
            sites: input.sites,
            approvedContentSha256: input.approvedContentSha256,
            stored,
            source: row.rendererSource,
            rendererType: row.rendererType,
            deps: row.deps ?? undefined,
            reads: row.reads,
            isPerson: true,
          }) ?? stored);
      await writeSitesOnly(tx, row.id, sites, input);
    }
    return {
      cell: {
        id: row.id,
        typeKey: row.typeKey,
        changeType: "updated" as const,
      },
      workspaceId: row.workspaceId,
    };
  });
  emitCellWritten(cell, { userId: input.userId, workspaceId });
  return cell;
}

/**
 * The websites this same code was allowed before, off its kept versions: one a
 * person took back is still one it needs, a picture host no line shows too.
 */
async function reachedBefore(
  db: DbOrTx,
  cell: { id: string; rendererSource: string | null }
): Promise<string[]> {
  const rows = await db
    .select({ definition: widgetDefinitionVersions.definition })
    .from(widgetDefinitionVersions)
    .where(
      and(
        eq(widgetDefinitionVersions.widgetDefinitionId, cell.id),
        eq(widgetDefinitionVersions.draft, false),
        drizzleSql`${widgetDefinitionVersions.definition} ->> 'rendererSource' = ${cell.rendererSource}`
      )
    )
    .orderBy(desc(widgetDefinitionVersions.version))
    .limit(10);
  return rows.reduce<string[]>((all, { definition }) => {
    const hosts = definition.externalHosts;
    return Array.isArray(hosts)
      ? union(
          all,
          hosts.filter((h): h is string => typeof h === "string")
        )
      : all;
  }, []);
}

/** The websites of one cell, for the host that draws it. */
export interface CellSitesView {
  /** It may reach these now. */
  allowed: string[];
  /** It needs these and may not reach them. */
  missing: string[];
  /** The open request that asks for them, if one is. */
  proposalId: string | null;
  /** What allowing them would let out, in words. */
  note: string;
  /**
   * What a yes to `allowed` and `missing` together names (`setSites`): this
   * code, what it reads and that list, as this answer shows them.
   */
  contentSha256: string;
  /** May this person allow them, or take one back? */
  mayChange: boolean;
}

/** The caller has checked that this person may see the cell. */
export async function readCellSites(input: {
  id: string;
  userId: string;
}): Promise<CellSitesView | null> {
  const db = await getDb();
  const cell = await readCell(db, input);
  if (!cell?.rendererSource || cell.rendererType !== "frame") return null;
  const allowed = cell.externalHosts ?? [];
  // The last request about THIS code names what it needs, a picture host that
  // no line of the code shows included. A request about older code does not.
  const [last] = await db
    .select({
      id: proposals.id,
      data: proposals.data,
      status: proposals.status,
    })
    .from(proposals)
    .where(
      and(
        eq(proposals.targetType, "cell"),
        eq(proposals.proposalType, ALLOW_SITES),
        eq(proposals.targetId, cell.id)
      )
    )
    .orderBy(desc(proposals.createdAt))
    .limit(1);
  const ask = last ? askOf(last.data) : null;
  const current =
    ask !== null && ask.contentSha256 === siteYesFingerprint(cell, ask.sites);
  const needs = union(
    union(current ? ask.sites : [], await reachedBefore(db, cell)),
    cellOutsideOrigins(cell.rendererSource, allowed)
  );
  const missing = needs.filter((s) => !allowed.includes(s));
  return {
    allowed,
    missing,
    contentSha256: siteYesFingerprint(cell, union(allowed, missing)),
    proposalId:
      current && last!.status === ProposalStatus.PENDING ? last!.id : null,
    note: await cellSitesNote(cell.reads, cell.workspaceId),
    mayChange: (await cellLiveRefusal(input.userId, cell.workspaceId)) === null,
  };
}
