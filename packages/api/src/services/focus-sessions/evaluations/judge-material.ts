/**
 * What the criteria judge reads: the session's ACTUAL work, not its labels.
 *
 * The judge used to be fed the goal plus each declared output as
 * `- <label> [done]`. A criterion like "mapped with file:line evidence" can
 * never be shown by a label, so every judge check came back `unmeasured`
 * ("the material only lists 'X [done]'") and escalated to the person —
 * making judge checks near-useless once done = verdict.
 *
 * `loadProducedMaterial` reads what the session PRODUCED through the one
 * outputs join (`listSessionOutputs`, floored on the session) and pulls the
 * text of each produced document / entity through the graph's per-kind read
 * floor (`hydrationScopeWhere`) — a far end the session owner cannot see is
 * never read, and the judge is told it is there and why it is not shown; so
 * is an outcome whose ref is a link or a kind the judge does not read.
 * `buildJudgeMaterial` packs it under a byte budget.
 *
 * `loadSubjectRecord` adds the RECORD the session worked on, as it stands now:
 * its fields, and each role's status and fields. A run that decides a lead
 * writes on the lead, not in a document, and the judge answered "the lead is
 * not in the material" (25 Dec 2026). What the agent SAYS when it closes over
 * open work is shown under its own heading, as a claim: the record counts more.
 *
 * Shown is only what EVERYBODY who reads the grade may open (`grade-readers.ts`):
 * the judge's reason is stored on the session and may quote its material.
 *
 * A produced item whose content could not be read says so in the material
 * ("[content could not be read: …]") — never an empty body the judge would
 * read as "nothing there".
 *
 * `loadRoomMaterial` adds the session ROOM: its latest human + agent messages
 * (evidence is often posted there, never in a document), read as the session
 * owner through the one history door. A room the owner cannot read ("room not
 * readable") or a failed read ("room unavailable") is written into the
 * material, never silently omitted.
 *
 * Budget: every produced item, the room and the posted evidence get a FAIR
 * share (water-filling — a short section keeps all of its text, what it leaves
 * is re-split among the rest), so a long first document can no longer starve a
 * later one. The head's own facts (goal, outputs, report, prior verdicts) are
 * cut only when they and the content do not fit, to at least a third of the
 * budget, so they never push the produced work and the room out. Inside the
 * room, its messages share the room's part the same way, so one long message
 * in a quiet room reaches the judge whole; a crowded room drops its OLDEST
 * messages first. A clipped document or message keeps its head AND its tail
 * (conclusions and logs land at the end). Every cut says how much it
 * dropped (`[clipped: N chars omitted]`), and a material with ANY cut opens
 * with a "CLIPPED MATERIAL" note — a criterion is never judged on a truncated
 * view without the judge being told (the IS judge prompt then prefers
 * "unmeasured" over a guess about the omitted part).
 *
 * Criterion-scoped excerpt: a cut by position (head + tail) loses the middle
 * of a long document, which is where the part a criterion is about often sits
 * (the live case: "every-claim-sourced" on a ~38k-char synthesis, unmeasured
 * with 22,018 chars omitted). When material must be cut, the caller builds it
 * once PER CRITERION with a `focus` (its key, statement and hint): a document
 * whose title or slot label the criterion names keeps its text before the
 * others (they keep a glimpse), and a document over its share keeps its
 * OUTLINE (every heading, each marked shown or omitted) plus the sections the
 * criterion's words point at, ranked by the one lexical matcher
 * (`utils/term-match.ts` `rankByTerms`). Every gap is still a
 * `[clipped: N chars omitted]` mark, so the judge can still answer
 * "unmeasured" when the excerpt cannot decide. Deterministic: no model call.
 */

import { TRPCError } from "@trpc/server";
import {
  db,
  documents,
  entities,
  focusSessions,
  links,
  liveLinkWhere,
  messages,
  MessageAuthorType,
  and,
  eq,
  inArray,
} from "@synap/database";
import { storage } from "@synap/storage";
import { isUuid } from "@synap-core/types/property-render";
import { boardTextWithoutRecordCopies } from "@synap-core/types/whiteboard";
import { queryChannelMessages } from "../../../utils/query-channel-messages.js";
import { isBoardDocument } from "../../whiteboards/served-board-body.js";
import { listSessionOutputs } from "../session-outputs.js";
import { readByAll } from "./grade-readers.js";
import { hydrationScopeWhere } from "../../object-graph/graph-service.js";
import { readThingRoles } from "../../status/status-roles.js";
import { rankByTerms } from "../../../utils/term-match.js";
import {
  clip,
  clipMark,
  excerptByQuery,
  type ExcerptSection,
} from "../../../utils/section-excerpt.js";
import type { SessionEvaluationRow } from "./record.js";
import type { PostedEvidence } from "./evaluate.js";

/**
 * PINNED to the IS route's `material` limit (synap-intelligence-service
 * `routes/session-intelligence/judge.ts`: `JUDGE_MATERIAL_MAX`). The repos
 * cannot import each other, so the two are kept equal by hand — raise the IS
 * value FIRST and deploy the IS before this; a larger material is a 400 there.
 */
export const MATERIAL_MAX = 16_000;
/**
 * The cap of an IS deployed before the raise (≤ aef1dd82). A judge call the IS
 * refuses as a bad request is retried ONCE with material rebuilt at this size
 * (`evaluate.ts`), so a pod deployed ahead of its IS still gets graded.
 */
export const LEGACY_IS_MATERIAL_MAX = 8_000;
const REPORT_MAX = 1200;
const EARLIER_MAX = 1200;
/**
 * The head's own facts (goal, outputs, report, prior verdicts) are cut only
 * when they and the content do not fit, and then keep at least this part of
 * the budget between them.
 */
const HEAD_SHARE = 1 / 3;
/** What one posted evidence key's `detail` keeps at most (the schema allows 2000). */
export const EVIDENCE_DETAIL_MAX = 600;
/** What the posted evidence keeps at most, all keys together. */
export const EVIDENCE_MAX = 4_000;
const EVIDENCE_HEADING = "POSTED EVIDENCE:";
/** Steps cancelled in the person's name: by them, or by the pod for them. */
export const CANCELLED_HEADING =
  "CANCELLED STEPS (by the person or by the pod, not by the agent):";
/** The reasons an agent gave: claims, never read as facts beside the facts. */
export const AGENT_SAYS_HEADING =
  "WHAT THE AGENT SAYS (its own claim, NOT proof: where a record below says otherwise, the record is right; a claim no record supports shows nothing):";
/** How many of the room's latest messages the judge reads. */
export const ROOM_MESSAGES_N = 20;
/**
 * The smallest slice of a long room message worth showing. When the room's
 * fair split would cut a message below it, the oldest messages are dropped
 * whole instead, so the judge reads the newest ones rather than twenty
 * fragments.
 */
const ROOM_MESSAGE_MIN = 400;
const CLIP_NOTE_HEAD = "NOTE: CLIPPED MATERIAL";
/**
 * The header note of a material with any cut in it: `cut` of the `total`
 * sections below were cut (a cut of the WHOLE material counts as one more
 * section on both sides).
 */
const clipNote = (cut: number, total: number) =>
  `${CLIP_NOTE_HEAD} — ${cut} of ${total} section${total === 1 ? "" : "s"} below ${
    cut === 1 ? "was" : "were"
  } cut to fit (each cut says "[clipped: N chars omitted]"). Judge only what is shown; a criterion that needs an omitted part is "unmeasured". If you answer unmeasured because of a cut, say so in the rationale.`;
/** Room for the note at its widest (4-digit counts) + its separator. */
const CLIP_NOTE_RESERVE = clipNote(9999, 9999).length + 2;

/** True when a built material had to cut anything (it opens with the note). */
export function isClippedMaterial(material: string): boolean {
  return material.startsWith(CLIP_NOTE_HEAD);
}

/** The criterion a material is built for: what the excerpt is chosen by. */
export interface JudgeFocus {
  key: string;
  statement: string;
  /** The criterion's "look at" hint — its words outrank the statement's. */
  hint?: string;
}

/**
 * What a document the criterion does NOT name (by title or slot label) keeps
 * before the named ones are served; it gets more only from what they leave.
 */
const OFF_FOCUS_GLIMPSE = 1_500;
/** A heading-less document is cut into paragraph chunks of about this size. */
const PARAGRAPH_CHUNK = 1_500;

/** One produced thing, with the text a judge can read. */
export interface ProducedMaterial {
  kind: string;
  title: string;
  /** The declared slot it satisfies, when one matched. */
  slotLabel?: string;
  text: string;
  /**
   * Why its content is NOT in the material (the owner cannot read it, or its
   * ref is a link or a kind the judge does not read). Set ⇒ `text` is empty
   * and the judge reads this one line instead of nothing.
   */
  notShown?: string;
}

/** The `notShown` of an output the session owner cannot read. */
const NOT_READABLE = "the session owner cannot read it";
/** A link a ref points at keeps this much of its URL in the material. */
const REF_URL_MAX = 200;
/** Neither its content nor its name is shown, and that is no fail. */
const NOT_FOR_ALL =
  'not everybody who can read this grade can open it. The work may be right: a criterion that needs it is "unmeasured", never "fail"';

const TEXT_DOC_TYPES = new Set(["markdown", "text", "code"]);

function isTextDocument(row: {
  type: string;
  mimeType: string | null;
  title: string;
}): boolean {
  if (TEXT_DOC_TYPES.has(row.type)) return true;
  if (row.mimeType?.startsWith("text/")) return true;
  if (row.mimeType === "application/json") return true;
  return /\.(md|markdown|txt)$/i.test(row.title);
}

async function documentText(row: {
  type: string;
  mimeType: string | null;
  title: string;
  storageKey: string | null;
}): Promise<string> {
  if (!row.storageKey) return "[no stored content]";
  if (!isTextDocument(row)) return `[${row.type} file — not readable as text]`;
  try {
    const text = (await storage.downloadBuffer(row.storageKey)).toString(
      "utf-8"
    );
    return isBoardDocument(row.type)
      ? (boardTextWithoutRecordCopies(text) ?? "[board not readable as text]")
      : text;
  } catch (err) {
    return `[content could not be read: ${err instanceof Error ? err.message : String(err)}]`;
  }
}

/**
 * The produced items of a session the owner can read, with their text. THROWS
 * when the outputs join itself fails — the caller's judge rung turns that into
 * "the judge could not run", never a verdict over labels only.
 */
export async function loadProducedMaterial(params: {
  sessionId: string;
  userId: string;
  /** Who else reads the grade (`otherGradeReaders`). */
  readers: readonly string[];
}): Promise<ProducedMaterial[]> {
  const { userId } = params;
  const joined = await listSessionOutputs({
    db,
    userId,
    sessionId: params.sessionId,
  });
  if (!joined) return [];
  const outputs = joined.outputs;

  // A declared output's own `ref` to a document or an entity (an outcome
  // pointed at work made outside the session, e.g. `synap doc create`): read
  // like produced material, through the same floor, unless already joined.
  // A ref the judge does not read (a link, or another kind of object) on a
  // slot nothing was produced for is named with why, never dropped without a
  // word (finding d294ec18). A produced output is already listed under its
  // own title.
  const joinedIds = new Set(outputs.map((o) => o.refId));
  const refSlots: Array<{
    kind: "document" | "entity";
    id: string;
    label: string;
  }> = [];
  const unreadRefs: ProducedMaterial[] = [];
  const undelivered = new Set<object>(joined.pendingExpected);
  const seenUrls = new Set<string>();
  for (const slot of [
    ...joined.pendingExpected,
    ...outputs.flatMap((o) => (o.expected ? [o.expected] : [])),
  ]) {
    const ref = slot.ref;
    if (!ref || slot.retiredAt) continue;
    if (!("kind" in ref)) {
      if (!undelivered.has(slot) || seenUrls.has(ref.url)) continue;
      seenUrls.add(ref.url);
      unreadRefs.push({
        kind: "link",
        title: slot.label,
        slotLabel: slot.label,
        text: "",
        notShown: `a link (${clip(ref.url, REF_URL_MAX, "head")}), which the judge cannot open`,
      });
      continue;
    }
    if (joinedIds.has(ref.id)) continue;
    const kind = ref.kind;
    if (kind !== "document" && kind !== "entity") {
      if (!undelivered.has(slot)) continue;
      joinedIds.add(ref.id);
      unreadRefs.push({
        kind,
        title: slot.label,
        slotLabel: slot.label,
        text: "",
        notShown: `a ${kind}, whose content the judge does not read`,
      });
      continue;
    }
    if (!isUuid(ref.id)) continue;
    joinedIds.add(ref.id);
    refSlots.push({ kind, id: ref.id, label: slot.label });
  }

  const docIds = [
    ...outputs
      .filter((o) => o.kind === "document" || o.kind === "capture")
      .map((o) => o.refId),
    ...refSlots.filter((r) => r.kind === "document").map((r) => r.id),
  ];
  const entityIds = [
    ...outputs.filter((o) => o.kind === "entity").map((o) => o.refId),
    ...refSlots.filter((r) => r.kind === "entity").map((r) => r.id),
  ];

  const entityRows = entityIds.length
    ? await db
        .select({
          id: entities.id,
          title: entities.title,
          preview: entities.preview,
          properties: entities.properties,
          documentId: entities.documentId,
        })
        .from(entities)
        .where(
          and(
            inArray(entities.id, entityIds),
            hydrationScopeWhere("entity", entities, userId)
          )
        )
    : [];
  const bodyIds = entityRows
    .map((e) => e.documentId)
    .filter((id): id is string => typeof id === "string");

  const allDocIds = [...new Set([...docIds, ...bodyIds])];
  const docRows = allDocIds.length
    ? await db
        .select({
          id: documents.id,
          title: documents.title,
          type: documents.type,
          mimeType: documents.mimeType,
          storageKey: documents.storageKey,
        })
        .from(documents)
        .where(
          and(
            inArray(documents.id, allDocIds),
            hydrationScopeWhere("document", documents, userId)
          )
        )
    : [];
  const [openRecords, openDocs, openViews] = await Promise.all([
    readByAll(
      "entity",
      entityRows.map((e) => e.id),
      params.readers
    ),
    readByAll(
      "document",
      docRows.map((d) => d.id),
      params.readers
    ),
    readByAll(
      "view",
      outputs.filter((o) => o.kind === "view").map((o) => o.refId),
      params.readers
    ),
  ]);
  const withheld = (id: string): boolean =>
    (entityRows.some((e) => e.id === id) && !openRecords.has(id)) ||
    (docIds.includes(id) &&
      docRows.some((d) => d.id === id) &&
      !openDocs.has(id)) ||
    (outputs.some((o) => o.kind === "view" && o.refId === id) &&
      !openViews.has(id));
  // Named by its slot's label, the session's own words, never by its title.
  const withheldItem = (
    kind: string,
    slotLabel?: string
  ): ProducedMaterial => ({
    kind,
    title: slotLabel ?? "an output",
    slotLabel,
    text: "",
    notShown: NOT_FOR_ALL,
  });
  const docText = new Map<string, string>();
  await Promise.all(
    docRows.map(async (d) => docText.set(d.id, await documentText(d)))
  );
  const entityById = new Map(entityRows.map((e) => [e.id, e]));
  const entityText = (e: (typeof entityRows)[number]): string => {
    const props =
      e.properties && Object.keys(e.properties as object).length
        ? `PROPERTIES: ${JSON.stringify(e.properties)}`
        : "";
    const body = !e.documentId
      ? ""
      : docText.has(e.documentId) && !openDocs.has(e.documentId)
        ? `[its text is not shown: ${NOT_FOR_ALL}]`
        : (docText.get(e.documentId) ?? "");
    return [e.preview ?? "", props, body].filter(Boolean).join("\n");
  };

  // Not visible to the owner: its content is never read, and the judge is
  // told it exists under the title the session's own outputs list shows.
  const out: ProducedMaterial[] = [];
  for (const o of outputs) {
    const slotLabel = o.expected?.label;
    if (withheld(o.refId)) {
      out.push(withheldItem(o.kind, slotLabel));
      continue;
    }
    if (o.kind === "document" || o.kind === "capture") {
      const text = docText.get(o.refId);
      out.push(
        text === undefined
          ? {
              kind: o.kind,
              title: o.title,
              slotLabel,
              text: "",
              notShown: NOT_READABLE,
            }
          : { kind: o.kind, title: o.title, slotLabel, text }
      );
    } else if (o.kind === "entity") {
      const e = entityById.get(o.refId);
      if (!e) {
        out.push({
          kind: "entity",
          title: o.title,
          slotLabel,
          text: "",
          notShown: NOT_READABLE,
        });
        continue;
      }
      out.push({
        kind: "entity",
        title: e.title ?? o.title,
        slotLabel,
        text: entityText(e),
      });
    } else {
      // A view / cell / url: its title is all a text judge can use.
      out.push({ kind: o.kind, title: o.title, slotLabel, text: "" });
    }
  }
  const docTitle = new Map(docRows.map((d) => [d.id, d.title]));
  // A ref the owner cannot read is named by its SLOT's label (the session's
  // own words), never by the far object's title.
  const unreadable = (kind: string, label: string): ProducedMaterial => ({
    kind,
    title: label,
    slotLabel: label,
    text: "",
    notShown: NOT_READABLE,
  });
  for (const r of refSlots) {
    if (withheld(r.id)) {
      out.push(withheldItem(r.kind, r.label));
      continue;
    }
    if (r.kind === "document") {
      const text = docText.get(r.id);
      if (text === undefined) {
        out.push(unreadable("document", r.label));
        continue;
      }
      const title = docTitle.get(r.id) ?? r.label;
      out.push({ kind: "document", title, slotLabel: r.label, text });
    } else {
      const e = entityById.get(r.id);
      if (!e) {
        out.push(unreadable("entity", r.label));
        continue;
      }
      out.push({
        kind: "entity",
        title: e.title ?? r.label,
        slotLabel: r.label,
        text: entityText(e),
      });
    }
  }
  return [...out, ...unreadRefs];
}

/**
 * The record the session worked on, as it stands now, read as its owner; `null`
 * when it worked on none. First among the produced items: it is the fact the
 * agent's own words are held against. Its roles one by one: a role only some
 * readers of the grade see is left out, and the record itself when one of them
 * cannot open it.
 */
export async function loadSubjectRecord(params: {
  subjectEntityId: string | null;
  userId: string;
  /** Who else reads the grade (`otherGradeReaders`). */
  readers: readonly string[];
}): Promise<ProducedMaterial | null> {
  const { subjectEntityId: id, userId, readers } = params;
  if (!id) return null;
  const kind = "record this session worked on, as it stands now";
  const [entity] = await db
    .select({ title: entities.title, properties: entities.properties })
    .from(entities)
    .where(
      and(
        inArray(entities.id, [id]),
        hydrationScopeWhere("entity", entities, userId)
      )
    )
    .limit(1);
  if (!entity) return { kind, title: id, text: "", notShown: NOT_READABLE };
  if (!(await readByAll("entity", [id], readers)).has(id))
    return { kind, title: "a record", text: "", notShown: NOT_FOR_ALL };
  const [own, ...others] = await Promise.all(
    [userId, ...readers].map(
      async (reader) => (await readThingRoles(reader, [id])).get(id) ?? []
    )
  );
  const roles = own!.filter((role) =>
    others.every((seen) => seen.some((r) => r.facetId === role.facetId))
  );
  const fields = (properties: unknown) =>
    properties && Object.keys(properties as object).length
      ? ` ${JSON.stringify(properties)}`
      : "";
  return {
    kind,
    title: entity.title ?? id,
    text: [
      ...roles.map(
        (r) =>
          `ROLE ${r.slug}, status ${r.status ?? "none"}:${fields(r.properties)}`
      ),
      `PROPERTIES:${fields(entity.properties)}`,
    ].join("\n"),
  };
}

/** How many cancelled steps, and how much of each reason, the judge reads. */
const CANCELLED_STEPS_N = 10;
const CANCEL_REASON_MAX = 400;

/** A step (child session) that was cancelled, with the reason given for it. */
export interface CancelledStep {
  title: string;
  reason: string;
  /** Else a person's words, or the pod's own (cancelled in their name). */
  byAgent: boolean;
}

/** The session's cancelled steps that were given a reason. THROWS. */
export async function loadCancelledSteps(params: {
  sessionId: string;
  userId: string;
  /** Who else reads the grade: a step one of them cannot open is left out. */
  readers: readonly string[];
}): Promise<CancelledStep[]> {
  // Two reads: a link's ends are text, a session's id is a uuid.
  const steps = await db
    .select({ id: links.fromId })
    .from(links)
    .where(
      and(
        eq(links.fromType, "session"),
        eq(links.toType, "session"),
        eq(links.toId, params.sessionId),
        eq(links.linkType, "spawned_from"),
        liveLinkWhere()
      )
    );
  const stepIds = [
    ...(await readByAll(
      "session",
      steps.map((s) => s.id).filter(isUuid),
      params.readers
    )),
  ];
  if (stepIds.length === 0) return [];
  const rows = await db
    .select({ title: focusSessions.title, metadata: focusSessions.metadata })
    .from(focusSessions)
    .where(
      and(
        eq(focusSessions.userId, params.userId),
        eq(focusSessions.status, "cancelled"),
        inArray(focusSessions.id, stepIds)
      )
    )
    .orderBy(focusSessions.createdAt, focusSessions.id);
  return rows
    .flatMap((r) => {
      const run = (
        r.metadata as { run?: { cancel?: { reason?: unknown; by?: unknown } } }
      )?.run;
      const reason = run?.cancel?.reason;
      return typeof reason === "string" && reason.trim()
        ? [
            {
              title: r.title ?? "a step",
              reason: reason.trim(),
              byAgent: run?.cancel?.by !== params.userId,
            },
          ]
        : [];
    })
    .slice(-CANCELLED_STEPS_N);
}

/**
 * The session room's latest human + agent messages, oldest → newest. `ok` with
 * no messages is a true empty (no room, or nothing said); `refused` is a room
 * the session owner cannot read (a `channelId` pointed at someone else's
 * conversation) — the judge is told so and never sees it; `failed` is a read
 * that did not happen, and the material says so.
 */
export type RoomMaterial =
  | { status: "ok"; messages: Array<{ author: string; text: string }> }
  | { status: "refused" }
  | { status: "failed"; reason: string };

/**
 * The room of a session, read AS ITS OWNER through the one history door
 * (`queryChannelMessages` with `userId`: the canonical channel read floor,
 * plus the deleted / ephemeral filters). A session's `channelId` is a pointer,
 * not a grant — the room is read only when the owner can read that channel.
 * System / bot notices are noise, not evidence, and are left out. Messages are
 * read WHOLE: what fits is the builder's call, made against the whole budget.
 */
export async function loadRoomMaterial(params: {
  channelId: string | null;
  userId: string;
}): Promise<RoomMaterial> {
  const { channelId, userId } = params;
  if (!channelId) return { status: "ok", messages: [] };
  try {
    const rows = await queryChannelMessages<{
      authorType: string;
      content: string;
    }>(db, {
      channelId,
      userId,
      order: "desc",
      limit: ROOM_MESSAGES_N,
      columns: { authorType: true, content: true },
      extraWhere: inArray(messages.authorType, [
        MessageAuthorType.HUMAN,
        MessageAuthorType.AI_AGENT,
      ]),
    });
    return {
      status: "ok",
      messages: rows.reverse().map((r) => ({
        author: r.authorType === MessageAuthorType.HUMAN ? "person" : "agent",
        text: r.content,
      })),
    };
  } catch (err) {
    if (err instanceof TRPCError && err.code === "NOT_FOUND")
      return { status: "refused" };
    return {
      status: "failed",
      reason: err instanceof Error ? err.message : String(err),
    };
  }
}

/** The words a criterion is found by — hint first (the query keeps 8 terms). */
function focusQuery(focus: JudgeFocus): string {
  return [focus.hint ?? "", focus.statement, focus.key.replace(/[-_]+/g, " ")]
    .join(" ")
    .trim();
}

/**
 * Pure: `text` as contiguous sections (concatenated, they ARE `text`). Split
 * at markdown headings outside code fences; a document with none is cut into
 * paragraph chunks of about {@link PARAGRAPH_CHUNK} chars.
 */
function splitSections(text: string): ExcerptSection[] {
  const starts: Array<{ at: number; label: string }> = [];
  let at = 0;
  let fence = false;
  for (const line of text.split("\n")) {
    if (/^\s*(```|~~~)/.test(line)) fence = !fence;
    else if (!fence) {
      const m = /^#{1,6}[ \t]+(.+?)[ \t#]*$/.exec(line);
      if (m) starts.push({ at, label: m[1]! });
    }
    at += line.length + 1;
  }
  if (starts.length > 0) {
    if (starts[0]!.at > 0) starts.unshift({ at: 0, label: "(opening)" });
    return starts.map((s, k) => ({
      label: s.label,
      text: text.slice(s.at, starts[k + 1]?.at ?? text.length),
    }));
  }
  const chunks: ExcerptSection[] = [];
  let from = 0;
  const close = (to: number) => {
    const chunk = text.slice(from, to);
    const first = chunk.trim().split("\n")[0] ?? "";
    chunks.push({
      label: first.length > 60 ? `${first.slice(0, 60)}…` : first,
      text: chunk,
    });
    from = to;
  };
  for (const m of text.matchAll(/\n[ \t]*\n/g)) {
    const end = m.index! + m[0].length;
    if (end - from >= PARAGRAPH_CHUNK) close(end);
  }
  if (from < text.length) close(text.length);
  return chunks;
}

/**
 * Pure: a long document in ≤ `budget` chars, chosen for `focus`
 * (`utils/section-excerpt.ts`, the excerpt the knowledge answer cuts with too).
 */
function excerpt(text: string, budget: number, focus: JudgeFocus): string {
  return excerptByQuery(
    text,
    splitSections(text),
    budget,
    focusQuery(focus),
    "the criteria graded here"
  );
}

/**
 * Pure: the fair split, steered by `focus` when it cannot hold everything: a
 * produced item whose title or slot label the criterion names is served
 * first; the others keep {@link OFF_FOCUS_GLIMPSE} each, then share what the
 * named ones leave. No focus, a split that cuts nothing, or a criterion that
 * names all or none of the items = the plain {@link fairShares}.
 */
function focusedShares(
  produced: readonly ProducedMaterial[],
  lengths: readonly number[],
  budget: number,
  focus: JudgeFocus | undefined
): number[] {
  const even = fairShares(lengths, budget);
  if (!focus || lengths.every((n, i) => n <= even[i]!)) return even;
  const named = new Set(
    rankByTerms(
      focusQuery(focus),
      produced.map((p, i) => ({ p, i })),
      ({ p }) => ({ primary: [p.title, p.slotLabel ?? ""] })
    ).map((r) => r.item.i)
  );
  if (named.size === 0 || named.size === produced.length) return even;
  const first = fairShares(
    lengths.map((n, i) =>
      i < produced.length && !named.has(i) ? Math.min(n, OFF_FOCUS_GLIMPSE) : n
    ),
    budget
  );
  const left = Math.max(0, budget) - first.reduce((a, b) => a + b, 0);
  const more = fairShares(
    lengths.map((n, i) => n - first[i]!),
    left
  );
  return first.map((n, i) => n + more[i]!);
}

/**
 * Pure: split `budget` across texts so none starves another — the shortest
 * keep everything, the rest share what is left evenly (water-filling).
 */
export function fairShares(
  lengths: readonly number[],
  budget: number
): number[] {
  const shares = new Array<number>(lengths.length).fill(0);
  let left = Math.max(0, budget);
  const order = lengths
    .map((n, i) => [n, i] as const)
    .sort((a, b) => a[0] - b[0]);
  order.forEach(([n, i], k) => {
    const share = Math.min(n, Math.floor(left / (order.length - k)));
    shares[i] = share;
    left -= share;
  });
  return shares;
}

/**
 * Pure: the room's lines (oldest → newest) in ≤ `budget` chars. Every kept
 * message gets a fair share of the budget ({@link fairShares}); while a share
 * would cut a message below {@link ROOM_MESSAGE_MIN}, the OLDEST message is
 * dropped whole and the room opens with one mark naming what that cost.
 * `cut` = anything was dropped or clipped; `kept` = how many messages the
 * text shows (the room heading counts these, never the messages read).
 */
function packRoom(
  messages: ReadonlyArray<{ author: string; text: string }>,
  budget: number
): { text: string; cut: boolean; kept: number } {
  const lines = messages.map((m) => ({
    prefix: `[${m.author}] `,
    text: m.text,
  }));
  let dropped = 0;
  for (let from = 0; from < lines.length; from++) {
    const kept = lines.slice(from);
    const lead = from > 0 ? clipMark(dropped) : "";
    // Exactly what `join("\n")` below adds around the message texts.
    const overhead =
      kept.reduce((n, l) => n + l.prefix.length, 0) +
      kept.length -
      1 +
      (lead ? lead.length + 1 : 0);
    const shares = fairShares(
      kept.map((l) => l.text.length),
      budget - overhead
    );
    const readable = kept.every(
      (l, i) => shares[i]! >= l.text.length || shares[i]! >= ROOM_MESSAGE_MIN
    );
    if (readable || kept.length === 1) {
      return {
        text: [
          lead,
          ...kept.map((l, i) => `${l.prefix}${clip(l.text, shares[i]!)}`),
        ]
          .filter(Boolean)
          .join("\n"),
        cut: from > 0 || kept.some((l, i) => l.text.length > shares[i]!),
        kept: kept.length,
      };
    }
    dropped += lines[from]!.prefix.length + lines[from]!.text.length + 1;
  }
  return { text: "", cut: false, kept: 0 };
}

/**
 * Pure: the posted evidence as one line per key, `- <key>: passed|failed —
 * <detail>`, in ≤ `budget` chars. Every kept key keeps its verdict whole; its
 * detail is capped at {@link EVIDENCE_DETAIL_MAX} and the details share what
 * the verdicts leave ({@link fairShares}), each cut marked. Keys that do not
 * fit even bare are dropped from the end and counted on one closing line.
 * `cut` = any detail cut or any key dropped.
 */
function packEvidence(
  evidence: PostedEvidence,
  budget: number
): { text: string; cut: boolean } {
  const all = Object.entries(evidence).map(([key, e]) => {
    const detail = typeof e.detail === "string" ? e.detail : "";
    return {
      lead: `- ${key}: ${e.passed ? "passed" : "failed"}`,
      detail,
      // The least a shown detail costs: whole when shorter than a cut mark,
      // else the mark alone. `" — "` comes on top.
      least: detail
        ? Math.min(detail.length, clipMark(detail.length).length)
        : 0,
    };
  });
  const dropped = (n: number) =>
    n < all.length
      ? `- …${all.length - n} more evidence key${all.length - n === 1 ? "" : "s"} omitted to fit`
      : "";
  // What `n` keys cost with every detail at its least, newlines included.
  const floor = (n: number) => {
    const tail = dropped(n);
    const lines = n + (tail ? 1 : 0);
    return (
      all
        .slice(0, n)
        .reduce((s, l) => s + l.lead.length + (l.detail ? 3 + l.least : 0), 0) +
      tail.length +
      Math.max(0, lines - 1)
    );
  };
  let n = all.length;
  while (n > 0 && floor(n) > budget) n--;
  const kept = all.slice(0, n);
  const more = fairShares(
    kept.map((l) =>
      l.detail ? Math.min(l.detail.length, EVIDENCE_DETAIL_MAX) - l.least : 0
    ),
    budget - floor(n)
  );
  const shares = kept.map((l, i) => l.least + more[i]!);
  const tail = dropped(n);
  return {
    text: [
      ...kept.map((l, i) =>
        l.detail ? `${l.lead} — ${clip(l.detail, shares[i]!)}` : l.lead
      ),
      ...(tail ? [tail] : []),
    ].join("\n"),
    cut: n < all.length || kept.some((l, i) => l.detail.length > shares[i]!),
  };
}

/**
 * The room heading for the `kept` messages the room shows, `dropped` older
 * ones having been left out to fit. It counts what is SHOWN, so the judge
 * never reads "latest 20" over a room that shows 6.
 */
const roomHeadingFor = (kept: number, dropped: number) =>
  dropped > 0
    ? `SESSION ROOM (latest ${kept} message${kept === 1 ? "" : "s"}, oldest first; ${dropped} older dropped to fit):`
    : `SESSION ROOM (latest ${kept} message${kept === 1 ? "" : "s"}, oldest first):`;

/**
 * Pure: the judge's material, ≤ `max` chars ({@link MATERIAL_MAX} unless the
 * caller is retrying for an older IS). The head's facts (goal, declared
 * outputs, posted evidence, report) come first and the prior verdicts last;
 * the produced CONTENT, the session room and the posted evidence (capped,
 * {@link packEvidence}) share the bytes the facts leave through
 * {@link fairShares}. The facts are cut only when they and the content do not
 * fit ({@link HEAD_SHARE}). `judgedKeys` = the criteria being graded in
 * this call; their own earlier verdicts are withheld. `focus` = the criterion
 * this material is built for: it changes nothing unless something must be
 * cut, then it chooses what is kept ({@link focusedShares}, {@link excerpt}).
 */
export function buildJudgeMaterial(
  session: Pick<
    typeof focusSessions.$inferSelect,
    "goal" | "expectedOutputs" | "verificationReport"
  >,
  rows: readonly Pick<
    SessionEvaluationRow,
    "criterionKey" | "verdict" | "rationale"
  >[],
  evidence: PostedEvidence | undefined,
  produced: readonly ProducedMaterial[],
  room: RoomMaterial = { status: "ok", messages: [] },
  max: number = MATERIAL_MAX,
  judgedKeys: ReadonlySet<string> = new Set(),
  focus?: JudgeFocus,
  cancelledSteps: readonly CancelledStep[] = []
): string {
  const outputs = Array.isArray(session.expectedOutputs)
    ? (session.expectedOutputs as Array<{ label?: string; status?: string }>)
    : [];
  const goalPart = `GOAL: ${session.goal}`;
  const outputsPart = outputs.length
    ? `OUTPUTS:\n${outputs.map((o) => `- ${o.label ?? "?"} [${o.status ?? "pending"}]`).join("\n")}`
    : "";
  const { closedNotDone, ...report } = (session.verificationReport ??
    {}) as Record<string, unknown> & { closedNotDone?: { reason?: unknown } };
  const reason = closedNotDone?.reason;
  // The agent's words, never read as a fact beside the facts.
  const stepLines = (byAgent: boolean) =>
    cancelledSteps
      .filter((s) => s.byAgent === byAgent)
      .map(
        (s) =>
          `- step "${s.title}" was cancelled: ${clip(s.reason, CANCEL_REASON_MAX)}`
      );
  const says = [
    ...(typeof reason === "string" && reason.trim()
      ? [`- closing with work open: ${reason.trim()}`]
      : []),
    ...stepLines(true),
  ];
  const others = stepLines(false);
  const saysPart = [
    ...(others.length ? [`${CANCELLED_HEADING}\n${others.join("\n")}`] : []),
    ...(says.length ? [`${AGENT_SAYS_HEADING}\n${says.join("\n")}`] : []),
  ].join("\n\n");
  const reportPart = Object.keys(report).length
    ? `REPORT: ${clip(JSON.stringify(report), REPORT_MAX)}`
    : "";
  // Posted evidence is CONTENT, budgeted like the rest (finding d294ec18: an
  // unbudgeted evidence head pushed the produced documents and the room out).
  // Each key's verdict is kept; its detail is capped per key, the whole at
  // EVIDENCE_MAX, and below that it takes its fair share.
  const postedEvidence =
    evidence && Object.keys(evidence).length > 0 ? evidence : undefined;
  const evidenceText = postedEvidence
    ? packEvidence(postedEvidence, Infinity).text
    : "";
  // A judge must never read its own earlier verdict (a retry would cite it
  // as proof): the criteria being graded NOW are dropped. What stays are the
  // other criteria's recorded results — context about the session, framed as
  // NOT evidence (the IS judge prompt says the same).
  const priorRows = rows.filter((r) => !judgedKeys.has(r.criterionKey));
  const earlier = priorRows.length
    ? clip(
        `PRIOR VERDICTS ON OTHER CRITERIA (context, NOT evidence — never grade from these):\n${priorRows
          .map(
            (r) =>
              `- ${r.criterionKey}: ${r.verdict}${r.rationale ? ` — ${r.rationale}` : ""}`
          )
          .join("\n")}`,
        EARLIER_MAX
      )
    : "";

  // Every section that carries content competes for one budget, fairly.
  const producedHeading = "PRODUCED (the content of what this session made):";
  const headers = produced.map(
    (p) =>
      `### ${p.kind}: ${p.title}${p.slotLabel ? ` (for "${p.slotLabel}")` : ""}${
        p.notShown ? ` — content not shown: ${p.notShown}` : ""
      }`
  );
  const roomHeading =
    room.status === "failed"
      ? `SESSION ROOM: unavailable — the room could not be read (${room.reason}).`
      : room.status === "refused"
        ? "SESSION ROOM: not readable — the session owner cannot read this room."
        : room.messages.length
          ? // Budgeted at its widest; the heading the room is printed under
            // is built from what packRoom kept (`assemble` below).
            roomHeadingFor(room.messages.length, room.messages.length)
          : "";
  const roomText =
    room.status === "ok"
      ? room.messages.map((m) => `[${m.author}] ${m.text}`).join("\n")
      : "";
  // Content: every produced item, then the room, then the posted evidence.
  const texts = [...produced.map((p) => p.text), roomText, evidenceText];
  const roomAt = produced.length;
  const evidenceAt = produced.length + 1;
  // What each content section asks of the budget: evidence never more than
  // EVIDENCE_MAX, however much budget is left.
  const wants = texts.map((t, i) =>
    i === evidenceAt ? Math.min(t.length, EVIDENCE_MAX) : t.length
  );
  // The head's own facts. They are kept whole while they and the content fit;
  // only then are they cut, to their fair share of HEAD_SHARE of the budget,
  // so a long goal can no longer push the produced work and the room out.
  const headParts = [goalPart, outputsPart, saysPart, reportPart, earlier];
  // Everything but the head's facts and the content's text: headings, item
  // headers, line breaks, and the "\n\n" between the body's parts (`assemble`
  // joins BODY_PARTS of them).
  const BODY_PARTS = 8;
  const overhead =
    (produced.length ? producedHeading.length : 0) +
    headers.reduce((n, h) => n + h.length + 1, 0) +
    produced.filter((p) => p.text).length +
    (roomHeading ? roomHeading.length + 1 : 0) +
    (evidenceText ? EVIDENCE_HEADING.length + 1 : 0) +
    "\n\n".length * (BODY_PARTS - 1);

  // `reserve` = room kept for the clipped note. Returns the body and how many
  // sections had to be cut (the head counts as one).
  const assemble = (reserve: number) => {
    const headRoom = Math.max(
      Math.floor(max * HEAD_SHARE),
      max - overhead - reserve - wants.reduce((a, b) => a + b, 0)
    );
    const headWant = headParts.reduce((n, p) => n + p.length, 0);
    const headShares =
      headWant <= headRoom
        ? headParts.map((p) => p.length)
        : fairShares(
            headParts.map((p) => p.length),
            headRoom
          );
    const [goal, outputsLine, claims, reported, prior] = headParts.map((p, i) =>
      clip(p, headShares[i]!)
    );
    const headCut = headWant > headRoom;
    const fixed = headShares.reduce((a, b) => a + b, 0);
    const shares = focusedShares(
      produced,
      wants,
      max - fixed - overhead - reserve,
      focus
    );
    const shorten = (text: string, share: number) =>
      focus && text.length > share
        ? excerpt(text, share, focus)
        : clip(text, share);
    const producedPart = produced.length
      ? [
          producedHeading,
          ...produced.map((p, i) =>
            p.text
              ? `${headers[i]}\n${shorten(p.text, shares[i]!)}`
              : headers[i]
          ),
        ].join("\n")
      : "";
    const packed =
      room.status === "ok"
        ? {
            ...packRoom(room.messages, shares[roomAt]!),
            total: room.messages.length,
          }
        : { text: "", cut: false, kept: 0, total: 0 };
    const roomPart = packed.text
      ? `${roomHeadingFor(packed.kept, packed.total - packed.kept)}\n${packed.text}`
      : roomHeading;
    const posted = postedEvidence
      ? packEvidence(postedEvidence, shares[evidenceAt]!)
      : { text: "", cut: false };
    const evidencePart = posted.text
      ? `${EVIDENCE_HEADING}\n${posted.text}`
      : "";
    return {
      body: [
        goal,
        outputsLine,
        evidencePart,
        claims,
        reported,
        producedPart,
        roomPart,
        prior,
      ]
        .filter(Boolean)
        .join("\n\n"),
      cut:
        produced.filter((p, i) => p.text.length > shares[i]!).length +
        (packed.cut ? 1 : 0) +
        (posted.cut ? 1 : 0),
      headCut,
    };
  };

  const plain = assemble(0);
  if (plain.cut === 0 && !plain.headCut && plain.body.length <= max) {
    return plain.body;
  }
  // Something was cut: say so up top, so the judge never grades a truncated
  // view as if it were whole. A cut head (goal, outputs, report, prior
  // verdicts) counts as one more section on both sides of the count. The last
  // cut of the WHOLE body is a guard the budget above should never reach (the
  // IS refuses a material over its cap); it is marked like any other.
  const { body, cut, headCut } = assemble(CLIP_NOTE_RESERVE);
  const whole = body.length > max - CLIP_NOTE_RESERVE;
  const extra = (headCut ? 1 : 0) + (whole ? 1 : 0);
  const sections = texts.filter(Boolean).length;
  const note = clipNote(cut + extra, sections + extra);
  return `${note}\n\n${clip(body, max - note.length - 2, "head")}`;
}
