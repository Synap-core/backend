/**
 * `propose_reaction` (cleanup pack v3, pod health W2): declare a reaction (a
 * roll-up) on an existing link between two kinds, so a parent moves when its
 * parts are done. The subject is the link's SOURCE kind; the link is named by
 * `profileRelationId` = `<sourceKindId>><targetKindId>><relationDefId>` (a
 * `profile_relations` row has no id of its own; its key is that triple).
 *
 * Door: `linkProfileRelation` (`services/profiles/link-profile-relation.ts`),
 * the act behind `profileRelations.link`, run as the person who approved the
 * pack: it validates the declaration (`readRelationReactions`), checks their
 * write on the source kind's schema (re-linking an existing link needs the
 * editor level), upserts the link, audits it, and reconverges the compiled
 * reaction rules.
 *
 * Measured, never trusted: the link must still exist, its stored reactions
 * must read, the reaction must validate and no reaction of its kind may be
 * declared there already. The fact behind the suggestion: how many status
 * moves of the child kind the outbox recorded in the last
 * REACTION_FACT_WINDOW_DAYS with no roll-up to carry them.
 *
 * Undo: the link is re-linked with the reactions it had before, refused when
 * its reactions changed since (someone else's change is not undone).
 */

import { createHash } from "node:crypto";
import {
  db,
  and,
  eq,
  count,
  drizzleSql,
  profiles,
  profileRelations,
  lifecycleTransitionOutbox,
} from "@synap/database";
import {
  RELATION_REACTIONS_KEY,
  readRelationReactions,
} from "@synap-core/types/relations";
import { TRPCError } from "@trpc/server";
import {
  assertProfileSchemaWrite,
  assertRelationReactionsWrite,
} from "../../../utils/profile-schema-write-access.js";
import { linkProfileRelation } from "../../profiles/link-profile-relation.js";
import { registerCleanupAction } from "./registry.js";

/** How far back the child kind's status moves are counted. */
export const REACTION_FACT_WINDOW_DAYS = 30;

const DAY_MS = 24 * 60 * 60 * 1000;
const iso = (v: Date | string): string => new Date(v).toISOString();
const SEP = ">";

/** The id a cleanup item names a link between two kinds by. */
export function profileRelationId(link: {
  sourceProfileId: string;
  targetProfileId: string;
  relationDefId: string;
}): string {
  return [link.sourceProfileId, link.targetProfileId, link.relationDefId].join(
    SEP
  );
}

function parseProfileRelationId(id: string) {
  const parts = id.split(SEP);
  if (parts.length !== 3 || parts.some((p) => !p)) return null;
  const [sourceProfileId, targetProfileId, relationDefId] = parts as [
    string,
    string,
    string,
  ];
  return { sourceProfileId, targetProfileId, relationDefId };
}

/** The stored reactions as a list (one declaration may be stored bare). */
function storedReactions(metadata: unknown): unknown[] {
  const raw =
    metadata && typeof metadata === "object"
      ? (metadata as Record<string, unknown>)[RELATION_REACTIONS_KEY]
      : undefined;
  if (raw === undefined || raw === null) return [];
  return Array.isArray(raw) ? raw : [raw];
}

/** Key order never makes two equal declarations differ. */
function stableJson(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(stableJson).join(",")}]`;
  if (v && typeof v === "object") {
    const o = v as Record<string, unknown>;
    return `{${Object.keys(o)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${stableJson(o[k])}`)
      .join(",")}}`;
  }
  return JSON.stringify(v ?? null);
}

async function loadLink(
  key: NonNullable<ReturnType<typeof parseProfileRelationId>>
) {
  const [row] = await db
    .select({
      displayOrder: profileRelations.displayOrder,
      metadata: profileRelations.metadata,
    })
    .from(profileRelations)
    .where(
      and(
        eq(profileRelations.sourceProfileId, key.sourceProfileId),
        eq(profileRelations.targetProfileId, key.targetProfileId),
        eq(profileRelations.relationDefId, key.relationDefId)
      )
    );
  return row ?? null;
}

/** What the undo reads back. */
interface ReactionMaterialized {
  profileRelationId: string;
  workspaceId: string | null;
  /** The stored `metadata.reactions` before; null = none was stored. */
  priorReactions: unknown[] | null;
  /** What this item stored. */
  appliedReactions: unknown[];
}

const BAD_ID = `Name the link as <sourceKindId>${SEP}<targetKindId>${SEP}<relationDefId>`;

registerCleanupAction({
  action: "propose_reaction",

  async inspect({ ownerUserId, subjectId, params }) {
    const key = parseProfileRelationId(params?.profileRelationId ?? "");
    if (!key) return { ok: false, reason: BAD_ID };
    if (key.sourceProfileId !== subjectId) {
      return { ok: false, reason: "The link must start at this kind" };
    }
    const asked = readRelationReactions({
      [RELATION_REACTIONS_KEY]: [params.reaction],
    });
    if (asked.errors.length > 0 || asked.declarations.length !== 1) {
      return {
        ok: false,
        reason: `The reaction does not read: ${asked.errors.join(" ")}`,
      };
    }
    const reaction = asked.declarations[0]!;

    const [link, kinds] = await Promise.all([
      loadLink(key),
      db
        .select({
          id: profiles.id,
          slug: profiles.slug,
          displayName: profiles.displayName,
          workspaceId: profiles.workspaceId,
          userId: profiles.userId,
          isActive: profiles.isActive,
          createdAt: profiles.createdAt,
          updatedAt: profiles.updatedAt,
        })
        .from(profiles)
        .where(
          drizzleSql`${profiles.id} in (${key.sourceProfileId}::uuid, ${key.targetProfileId}::uuid)`
        ),
    ]);
    if (!link) return { ok: false, reason: "That link between kinds is gone" };
    const source = kinds.find((k) => k.id === key.sourceProfileId);
    const target = kinds.find((k) => k.id === key.targetProfileId);
    if (!source?.isActive || !target?.isActive) {
      return { ok: false, reason: "One of its kinds is gone" };
    }
    const prior = readRelationReactions(link.metadata);
    if (prior.errors.length > 0) {
      return {
        ok: false,
        reason: `Its reactions do not read: ${prior.errors.join(" ")}`,
      };
    }
    if (prior.declarations.some((d) => d.kind === reaction.kind)) {
      return {
        ok: false,
        reason: `A ${reaction.kind} is already declared on this link`,
      };
    }
    // The approver is checked by the door; filing for someone who could not
    // approve it themselves is refused here, with the door's own rule.
    try {
      await assertProfileSchemaWrite(db, ownerUserId, source, {
        level: "editor",
        actingWorkspaceId: source.workspaceId,
      });
      await assertRelationReactionsWrite(
        db,
        ownerUserId,
        { source, target },
        [reaction],
        source.workspaceId
      );
    } catch (err) {
      if (err instanceof TRPCError) {
        return { ok: false, reason: "Not this person's kind to change" };
      }
      throw err;
    }

    // The child is the end that is NOT the parent (default parent: target).
    const child = reaction.parent === "source" ? target : source;
    const since = new Date(Date.now() - REACTION_FACT_WINDOW_DAYS * DAY_MS);
    const [moves] = child.slug
      ? await db
          .select({ n: count() })
          .from(lifecycleTransitionOutbox)
          .where(
            and(
              drizzleSql`${lifecycleTransitionOutbox.createdAt} >= ${since.toISOString()}::timestamptz`,
              drizzleSql`${lifecycleTransitionOutbox.transition} ->> 'subjectType' = 'entity'`,
              drizzleSql`${lifecycleTransitionOutbox.transition} ->> 'profileSlug' = ${child.slug}`
            )
          )
      : [undefined];

    return {
      ok: true,
      subjectName: source.displayName,
      evidence: {
        createdAt: iso(source.createdAt),
        lastActivityAt: null,
        facts: [
          {
            key: "childStatusMoves",
            value: moves ? Number(moves.n) : null,
          },
          { key: "windowDays", value: REACTION_FACT_WINDOW_DAYS },
          {
            key: "parentKind",
            value: (reaction.parent === "source" ? source : target).displayName,
          },
          { key: "childKind", value: child.displayName },
        ],
      },
      snapshot: {
        updatedAt: iso(source.updatedAt),
        // Any change to the link's reactions moves it.
        fingerprint: createHash("sha256")
          .update(stableJson(storedReactions(link.metadata)))
          .digest("hex")
          .slice(0, 16),
      },
      params: {
        profileRelationId: profileRelationId(key),
        reaction,
      },
    };
  },

  async apply(item, ctx) {
    const key = parseProfileRelationId(item.params.profileRelationId);
    if (!key) throw new Error(BAD_ID);
    const link = await loadLink(key);
    if (!link) throw new Error("That link between kinds is gone");
    const [source] = await db
      .select({ workspaceId: profiles.workspaceId })
      .from(profiles)
      .where(eq(profiles.id, key.sourceProfileId));
    const workspaceId = source?.workspaceId ?? null;
    const metadata = (link.metadata ?? {}) as Record<string, unknown>;
    const had = metadata[RELATION_REACTIONS_KEY];
    const next = [...storedReactions(metadata), item.params.reaction];
    await linkProfileRelation({
      userId: ctx.approverUserId,
      workspaceId,
      ...key,
      displayOrder: link.displayOrder,
      metadata: { ...metadata, [RELATION_REACTIONS_KEY]: next },
      auditData: {
        reactions: next,
        fromCleanupPack: { packId: ctx.packId, itemRef: item.ref },
      },
    });
    const materialized: ReactionMaterialized = {
      profileRelationId: item.params.profileRelationId,
      workspaceId,
      priorReactions:
        had === undefined || had === null ? null : storedReactions(metadata),
      appliedReactions: next,
    };
    return { materialized };
  },

  async revert(item, materialized, ctx) {
    const stored = materialized as Partial<ReactionMaterialized> | null;
    const key = parseProfileRelationId(stored?.profileRelationId ?? "");
    if (!stored || !key || !Array.isArray(stored.appliedReactions)) {
      throw new Error("This item left no record to undo");
    }
    const link = await loadLink(key);
    if (!link) throw new Error("That link between kinds is gone");
    const metadata = { ...((link.metadata ?? {}) as Record<string, unknown>) };
    if (
      stableJson(storedReactions(metadata)) !==
      stableJson(stored.appliedReactions)
    ) {
      throw new Error(
        "Its reactions changed since; change them on the kind's page"
      );
    }
    if (stored.priorReactions === null || stored.priorReactions === undefined) {
      delete metadata[RELATION_REACTIONS_KEY];
    } else {
      metadata[RELATION_REACTIONS_KEY] = stored.priorReactions;
    }
    await linkProfileRelation({
      userId: ctx.approverUserId,
      workspaceId: stored.workspaceId ?? null,
      ...key,
      displayOrder: link.displayOrder,
      metadata,
      auditData: {
        reactions: metadata[RELATION_REACTIONS_KEY] ?? null,
        fromCleanupPack: { packId: ctx.packId, itemRef: item.ref, undo: true },
      },
    });
  },
});
