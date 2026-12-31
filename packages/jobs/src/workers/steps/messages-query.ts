/**
 * `messages_query` source step — reads a client's stored chat messages, with
 * the `all-channels` fan-out and `includeDocuments` linked-document gather.
 */
import { grantReadClauseFor } from "@synap/database/grant-read-hook";
import { inRunSpace } from "../../utils/run-space.js";
import {
  db,
  eq,
  and,
  or,
  isNull,
  inArray,
  desc,
  entities,
  channels,
  messages,
  documents,
  links,
  drizzleSql,
  EntityBodyService,
  eventRepository,
  personOfOwner,
} from "@synap/database";
import {
  channelVisibilityWhere,
  channelsEverybodyReads,
  everybodyReadsClause,
  readableObjectIds,
} from "@synap/database/channel-visibility";
import { runReaders, runReadWhere } from "../entity-query-scope.js";
import type { AutomationReadScope } from "@synap-core/types/automations";
import { leftOut } from "../../utils/left-out-conversations.js";
import { ChannelType } from "@synap/database/schema";
import { resolveTemplate } from "../template-resolve.js";
import { logger } from "../automation-executor-logger.js";
import type { StepContext } from "../automation-executor-types.js";

const MESSAGES_QUERY_TOTAL_CEILING = 200;
/** Per-document body-preview cap (chars) so a long doc can't dominate the budget. */
const MESSAGES_QUERY_DOC_BODY_CAP = 4000;
/** Bound the linked-document gather. */
const MESSAGES_QUERY_DOC_LIMIT = 20;

/** One message projected into the node's output shape. */
type MessagesQueryRow = {
  role: string;
  content: string;
  metadata: unknown;
  timestamp: Date | string;
};
function projectMessage(m: MessagesQueryRow) {
  return {
    role: m.role,
    content: m.content,
    authorName:
      (m.metadata as { sender?: { name?: string } } | null)?.sender?.name ??
      null,
    createdAt:
      m.timestamp instanceof Date ? m.timestamp.toISOString() : m.timestamp,
  };
}

/**
 * Gather the entity's linked documents (title + DB-only body preview) for the
 * `includeDocuments` flag. Mirrors how `getThreadContext` resolves linked
 * entities → documents: candidate documents are the subject entity's OWN body
 * document (`entities.documentId`) PLUS the body documents of entities linked to
 * it (`links` where either endpoint is `(entity, subjectEntityId)`). Records and
 * documents take the floors of this node: the run's space, the owner's own
 * read rule, and what everybody who reads the run reads (`runReaders`, as a
 * `query` step). Bodies use `EntityBodyService.getPreview` (DB-only version
 * content, no MinIO fetch).
 */
async function gatherLinkedDocuments(
  subjectEntityId: string,
  workspaceId: string | null,
  ownerId: string,
  readScope?: AutomationReadScope
): Promise<
  Array<{
    documentId: string;
    entityId: string;
    title: string | null;
    body: string | null;
  }>
> {
  // Linked entities (either direction) whose OTHER endpoint is an entity —
  // floored to links the automation's workspace may see (workspace OR pod-wide).
  const linkRows = await db
    .select({
      fromType: links.fromType,
      fromId: links.fromId,
      toType: links.toType,
      toId: links.toId,
    })
    .from(links)
    .where(
      and(
        inRunSpace(links.workspaceId, workspaceId),
        or(
          and(eq(links.fromType, "entity"), eq(links.fromId, subjectEntityId)),
          and(eq(links.toType, "entity"), eq(links.toId, subjectEntityId))
        )
      )
    )
    .limit(100);

  const entityIds = new Set<string>([subjectEntityId]);
  for (const l of linkRows) {
    if (
      l.fromType === "entity" &&
      l.fromId === subjectEntityId &&
      l.toType === "entity"
    )
      entityIds.add(l.toId);
    if (
      l.toType === "entity" &&
      l.toId === subjectEntityId &&
      l.fromType === "entity"
    )
      entityIds.add(l.fromId);
  }

  const readableEntities = await readableObjectIds(db, "entity", ownerId, [
    ...entityIds,
  ]);
  if (readableEntities.size === 0) return [];
  const entityRows = await db.query.entities.findMany({
    where: and(
      inArray(entities.id, [...readableEntities]),
      inRunSpace(entities.workspaceId, workspaceId),
      isNull(entities.deletedAt),
      await runReadWhere({ workspaceId, ownerId, readScope })
    ),
    columns: { id: true, title: true, documentId: true },
  });
  const docToEntity = new Map<
    string,
    { entityId: string; entityTitle: string | null }
  >();
  for (const e of entityRows) {
    if (e.documentId)
      docToEntity.set(e.documentId, {
        entityId: e.id,
        entityTitle: e.title ?? null,
      });
  }
  const documentIds = [
    ...(await readableObjectIds(db, "document", ownerId, [
      ...docToEntity.keys(),
    ])),
  ];
  if (documentIds.length === 0) return [];

  // Content gate: the run's space again, on the document itself, and
  // everybody who reads the run reads it.
  const people = await runReaders({ workspaceId, ownerId, readScope });
  const docRows = await db.query.documents.findMany({
    where: and(
      inArray(documents.id, documentIds),
      inRunSpace(documents.workspaceId, workspaceId),
      isNull(documents.deletedAt),
      people
        ? await everybodyReadsClause(db, "document", documents.id, people)
        : undefined,
      // The owner's own team roles (0597), as every run read.
      grantReadClauseFor(documents.id, ownerId)
    ),
    columns: { id: true, title: true },
    limit: MESSAGES_QUERY_DOC_LIMIT,
  });

  const bodyService = new EntityBodyService(db, eventRepository);
  const out: Array<{
    documentId: string;
    entityId: string;
    title: string | null;
    body: string | null;
  }> = [];
  for (const d of docRows) {
    const preview = await bodyService.getPreview(d.id);
    const owner = docToEntity.get(d.id);
    out.push({
      documentId: d.id,
      entityId: owner?.entityId ?? subjectEntityId,
      title: d.title ?? owner?.entityTitle ?? null,
      body: preview ? preview.slice(0, MESSAGES_QUERY_DOC_BODY_CAP) : null,
    });
  }
  return out;
}

/**
 * Execute a messages_query SOURCE step: read a client's stored chat messages.
 *
 * Resolution: an explicit `channelId` wins; otherwise, for `subjectEntityId`:
 *   - DEFAULT `scope: "single-external"` — the single EXTERNAL client-comms
 *     channel bound to the entity (today's exact, unchanged behavior). An entity
 *     often has BOTH a team THREAD and an EXTERNAL client-comms channel bound to
 *     the same contextObjectId; the default reads the EXTERNAL one only.
 *   - `scope: "all-channels"` — the "gathering primitive": EVERY channel bound
 *     to the entity (optionally filtered by `channelTypes` / `branchPurpose`),
 *     each channel's recent history MERGED chronologically, each message tagged
 *     with its `source` channel so a downstream `ai.generate` can attribute it.
 *
 * ACCESS FLOOR (mandatory, identical in every branch): a channel/document must
 * live in the run's space or in none (`inRunSpace`) AND be one the automation's
 * OWNER may read — `channelVisibilityWhere` for channels, the registered
 * entity/document floors for linked records. The run's space alone would hand
 * one member another member's conversation that is in no space. (jobs cannot
 * import @synap/api, so both rules are reached through @synap/database.)
 *
 * AND THE PERSON'S: a channel must also be one the automation's own person
 * reads (`channelVisibilityWhere`, the one channel floor). An automation filed
 * in a space does not open a colleague's correspondence, or their chat with
 * their AI, to whoever wrote it. `ownerId` is the automation's owner; an
 * agent's is the person it acts for, and one nobody owns reads as itself.
 *
 * AND EVERYBODY'S WHO READS WHAT IT WRITES (`channelsEverybodyReads`): in a
 * space with other people, a conversation of its person that is not shared with
 * them is left out, and `leftOut` says how many. Alone in the space, nothing is.
 *
 * DEFAULT output (single channel):
 * `{ messages: [{ role, content, authorName, createdAt }], channelId, count }`.
 * FAN-OUT output is a SUPERSET (see MessagesQueryNodeDef doc). `includeDocuments`
 * adds `documents` in either mode.
 */
export async function executeMessagesQueryStep(
  data: {
    subjectEntityId?: string;
    channelId?: string;
    limit?: number;
    scope?: string;
    channelTypes?: string[];
    branchPurpose?: string;
    includeDocuments?: boolean;
  },
  context: StepContext,
  workspaceId: string | null,
  ownerId: string,
  /** The automation's `triggerConfig.readScope` (`runReadWhere`). */
  readScope?: AutomationReadScope
): Promise<Record<string, unknown>> {
  const limit = Math.min(Math.max(Number(data.limit ?? 40), 1), 200);
  const person = (await personOfOwner(db, ownerId)) ?? ownerId;
  // Both floors: what its owner reads AND what its person reads. For a person
  // (or an owner that stands for nobody) the two are one; an agent's
  // automation never reads its person's own conversations the agent cannot.
  const personReads = and(
    channelVisibilityWhere(ownerId),
    channelVisibilityWhere(person)
  )!;
  /** Of the channels its person reads, those its other readers do too. */
  const shared = async <T extends { id: string }>(found: T[]) => {
    const everybody = await channelsEverybodyReads(
      db,
      found.map((c) => c.id),
      { workspaceId: workspaceId ?? null, knownReader: person }
    );
    const kept = found.filter((c) => everybody.has(c.id));
    return {
      kept,
      ...leftOut(found.length - kept.length, workspaceId ?? null),
    };
  };

  // The id fields may reference trigger payload / prior step outputs.
  const subjectEntityId = data.subjectEntityId
    ? resolveTemplate(data.subjectEntityId, context) || undefined
    : undefined;
  let channelId = data.channelId
    ? resolveTemplate(data.channelId, context) || undefined
    : undefined;

  // Additive linked-document gather (either mode; requires a resolved subject).
  const documentsOut =
    data.includeDocuments && subjectEntityId
      ? await gatherLinkedDocuments(
          subjectEntityId,
          workspaceId,
          ownerId,
          readScope
        )
      : undefined;
  const withDocs = (out: Record<string, unknown>): Record<string, unknown> =>
    documentsOut ? { ...out, documents: documentsOut } : out;

  // ---- FAN-OUT: scope="all-channels" over a subject entity (no explicit channelId) ----
  if (data.scope === "all-channels" && !channelId && subjectEntityId) {
    const typeFilter = data.channelTypes?.length
      ? or(
          ...data.channelTypes.map(
            (t) => drizzleSql`${channels.channelType} = ${t}`
          )
        )
      : undefined;
    const found = await db.query.channels.findMany({
      where: and(
        eq(channels.contextObjectType, "entity"),
        eq(channels.contextObjectId, subjectEntityId),
        data.branchPurpose
          ? eq(channels.branchPurpose, data.branchPurpose)
          : undefined,
        typeFilter,
        // SAME FLOOR as the single-channel path.
        inRunSpace(channels.workspaceId, workspaceId),
        personReads,
        // The person's team roles, as every run read (`grantReadClauseFor`).
        grantReadClauseFor(channels.id, ownerId)
      ),
      columns: {
        id: true,
        channelType: true,
        branchPurpose: true,
        title: true,
      },
      orderBy: [desc(channels.updatedAt)],
      limit: 50,
    });

    const { kept: chans, ...left } = await shared(found);
    if (chans.length === 0) {
      return withDocs({
        ...left,
        messages: [],
        channelId: null,
        count: 0,
        channels: [],
        truncated: false,
      });
    }

    const merged: Array<
      ReturnType<typeof projectMessage> & { source: unknown }
    > = [];
    for (const ch of chans) {
      const rows = await db.query.messages.findMany({
        where: and(
          eq(messages.channelId, ch.id),
          isNull(messages.deletedAt),
          // Ephemeral recaps ("catch me up") are live-only — never gathered
          // into a fresh synthesis context (the canonical read triad).
          eq(messages.ephemeral, false)
        ),
        columns: { role: true, content: true, metadata: true, timestamp: true },
        orderBy: [desc(messages.timestamp)],
        limit,
      });
      const source = {
        channelId: ch.id,
        channelType: ch.channelType,
        branchPurpose: ch.branchPurpose ?? null,
        title: ch.title ?? null,
      };
      for (const m of rows) merged.push({ ...projectMessage(m), source });
    }

    // Merge chronologically (oldest → newest) across all channels.
    merged.sort((a, b) =>
      String(a.createdAt).localeCompare(String(b.createdAt))
    );

    let truncated = false;
    let capped = merged;
    if (merged.length > MESSAGES_QUERY_TOTAL_CEILING) {
      truncated = true;
      // Keep the MOST-RECENT ceiling messages.
      capped = merged.slice(merged.length - MESSAGES_QUERY_TOTAL_CEILING);
      logger.warn(
        {
          subjectEntityId,
          workspaceId,
          gathered: merged.length,
          ceiling: MESSAGES_QUERY_TOTAL_CEILING,
          channels: chans.length,
        },
        "messages_query all-channels: gathered history exceeded ceiling — truncated to most-recent"
      );
    }

    return withDocs({
      ...left,
      messages: capped,
      channelId: null,
      count: capped.length,
      channels: chans.map((c) => ({
        id: c.id,
        channelType: c.channelType,
        branchPurpose: c.branchPurpose ?? null,
        title: c.title ?? null,
      })),
      truncated,
    });
  }

  // ---- DEFAULT: single channel (explicit channelId, or single-external subject) ----
  let left: Awaited<ReturnType<typeof shared>> | undefined;
  if (channelId) {
    const ch = await db.query.channels.findFirst({
      where: and(
        eq(channels.id, channelId),
        inRunSpace(channels.workspaceId, workspaceId),
        personReads,
        // The person's team roles, as every run read (`grantReadClauseFor`).
        grantReadClauseFor(channels.id, ownerId)
      ),
      columns: { id: true },
    });
    if (!ch) {
      throw new Error(
        `messages_query: channel ${channelId} not visible in workspace ${workspaceId} to the person this automation runs for`
      );
    }
    left = await shared([ch]);
    channelId = left.kept[0]?.id;
  } else if (subjectEntityId) {
    // Resolve the client's CLIENT-COMMS channel (where the client's messages are
    // ingested) — channelType EXTERNAL. An entity often has BOTH a team THREAD
    // and an EXTERNAL client-comms channel bound to the same contextObjectId; we
    // must read the EXTERNAL one, never the team thread (which carries team
    // chatter, not the client's messages).
    const found = await db.query.channels.findMany({
      where: and(
        eq(channels.contextObjectType, "entity"),
        eq(channels.contextObjectId, subjectEntityId),
        eq(channels.channelType, ChannelType.EXTERNAL),
        inRunSpace(channels.workspaceId, workspaceId),
        personReads,
        // The person's team roles, as every run read (`grantReadClauseFor`).
        grantReadClauseFor(channels.id, ownerId)
      ),
      columns: { id: true },
      orderBy: [desc(channels.updatedAt)],
      limit: 50,
    });
    left = await shared(found);
    channelId = left.kept[0]?.id;
  }
  const said = left?.leftOut ? { leftOut: left.leftOut } : {};

  if (!channelId) {
    // No channel given and none bound to the entity — empty set (additive).
    return withDocs({ ...said, messages: [], channelId: null, count: 0 });
  }

  const rows = await db
    .select({
      role: messages.role,
      content: messages.content,
      metadata: messages.metadata,
      timestamp: messages.timestamp,
    })
    .from(messages)
    .where(
      and(
        eq(messages.channelId, channelId),
        isNull(messages.deletedAt),
        // Canonical read triad: ephemeral "catch me up" recaps are live-only and
        // must never be gathered into a fresh synthesis context (matches the
        // all-channels fan-out branch above — the invariant holds on BOTH paths).
        eq(messages.ephemeral, false)
      )
    )
    .orderBy(desc(messages.timestamp))
    .limit(limit);

  // Re-order oldest → newest for downstream iteration.
  const ordered = rows.reverse().map(projectMessage);

  return withDocs({
    ...said,
    messages: ordered,
    channelId,
    count: ordered.length,
  });
}
