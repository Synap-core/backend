/**
 * Shape writers — ONE per canonical shape (decision D7 of plan 8b0929c2), PURE.
 *
 * A writer turns one provider record into a sync graph through the record's
 * DECLARED field paths (`sync-mapping.ts`) and owns the rules every tool shares
 * for that shape: how a person is identified (email, then phone), when an
 * attendee or a correspondent is not a person (the owner, a room, an automated
 * sender), how an event's links and place are read. A tool never re-declares
 * those rules; it declares only where its fields are.
 *
 * Writers return a `ShapeSkip` for a record that maps to nothing, naming why
 * (the mapping's rule or the cause); the runner counts it as skipped under
 * that reason (as it does a graph with no entity).
 */

import {
  conditionHolds,
  readList,
  readPath,
  readRawString,
  readText,
  DECLARED_RECORD_LIMITS,
  convertDeclaredValue,
  isScaledSource,
  readPropertyValue,
  type ContactMapping,
  type DeclaredValueType,
  type CorrespondentsMapping,
  type DeclaredRecordMapping,
  type EventMapping,
  type MappingCondition,
  type SyncKindMapping,
  type ThreadMapping,
} from "./sync-mapping.js";
import {
  channelMessageKey,
  emptySyncGraph,
  isAutomatedAddress,
  markExtracted,
  mergeSyncGraph,
  parseAddressList,
  participantsGraph,
  personRef,
  RELATION_ATTENDED_BY,
  RELATION_RELATES_TO,
  type Participant,
  type SyncChannelMessage,
  type SyncChannelRecord,
  type SyncGraph,
  type SyncGraphEntity,
} from "./sync-graph.js";
import { SKIP_REASONS } from "./sync-skips.js";
import { sameAsSignalValue } from "./same-as.js";

/** A record a writer does not write, and why. */
export interface ShapeSkip {
  /** A `SKIP_REASONS` value, or `skip_when:<condition>` (the author's rule). */
  skip: string;
}

/** The key an author's `skipWhen` condition is counted under. */
export function skipWhenReason(c: MappingCondition): string {
  const test =
    c.contains !== undefined
      ? ` contains ${c.contains}`
      : c.equals !== undefined
        ? `=${c.equals}`
        : "";
  return `skip_when:${c.path}${test}`;
}

/** The first author's rule that skips this record, or null. */
function skippedByRule(
  item: unknown,
  skipWhen: readonly MappingCondition[]
): ShapeSkip | null {
  const rule = skipWhen.find((c) => conditionHolds(item, c));
  return rule ? { skip: skipWhenReason(rule) } : null;
}

/** Narrow a writer's answer: a skip, or what it wrote. */
export function isShapeSkip(x: unknown): x is ShapeSkip {
  return typeof (x as ShapeSkip | null)?.skip === "string";
}

// ── event / record ──────────────────────────────────────────────────────────────

export interface EventShapeResult {
  externalId: string;
  /** The event's ref inside `graph`. */
  ref: string;
  graph: SyncGraph;
  isAllDay: boolean;
}

export function eventShapeRef(externalId: string): string {
  return `event:${externalId}`;
}

export function writeEventShape(
  mapping: EventMapping,
  item: unknown,
  provider: string
): EventShapeResult | ShapeSkip {
  const r = mapping.record;
  const externalId = readText(item, r.id);
  const startDate = readText(item, r.start);
  if (!externalId || !startDate) return { skip: SKIP_REASONS.incomplete };
  const ruled = skippedByRule(item, r.skipWhen);
  if (ruled) return ruled;

  const endDate = readText(item, r.end);
  const isAllDay = r.allDay
    ? !!readPath(item, r.allDay.present) && !readPath(item, r.allDay.absent)
    : false;
  const title = readText(item, r.title) || "(untitled event)";
  // Physical address only — a link goes in calendarLink, not location.
  const rawLocation = readRawString(item, r.location);
  const location =
    rawLocation && !/^https?:\/\//i.test(rawLocation)
      ? rawLocation.trim()
      : undefined;
  // Prefer the meeting link; fall back to the event's own page.
  const url = readText(item, r.url);
  const calendarLink = readText(item, r.meetingUrl) || url;
  const description = readText(item, r.description);

  // Attendees we can act on: has an email, and no skip condition holds (the
  // owner's own row, a room).
  const a = r.attendees;
  const attendees = a
    ? readList(item, a.list).filter(
        (x) =>
          !!readText(x, a.email) &&
          !a.skipWhen.some((c) => conditionHolds(x, c))
      )
    : [];
  const attendeeSummary = attendees.map((x) => {
    const name = a ? readText(x, a.name) : undefined;
    const status = a?.status ? readPath(x, a.status) : undefined;
    return {
      email: readText(x, a!.email)!,
      ...(name ? { name } : {}),
      ...(status ? { responseStatus: status } : {}),
    };
  });

  // An occurrence of a series lands as the SERIES (defect 9): identified by
  // the series id, so every occurrence folds into one record by ref
  // (`mergeSyncGraph` keeps the next upcoming one, `foldSeriesOccurrence`).
  const seriesId = r.series ? readText(item, r.series.id) : undefined;
  const recurrence =
    seriesId && r.series?.rule ? readText(item, r.series.rule) : undefined;
  const recordId = seriesId ?? externalId;
  const ref = eventShapeRef(recordId);
  const graph = emptySyncGraph();
  graph.entities.push({
    ref,
    profileSlug: "event",
    title,
    properties: {
      ...(r.idProperty ? { [r.idProperty]: recordId } : {}),
      source: provider,
      startDate,
      ...(endDate ? { endDate } : {}),
      ...(location ? { location } : {}),
      ...(calendarLink ? { calendarLink } : {}),
      ...(description ? { description } : {}),
      ...(attendeeSummary.length > 0 ? { attendees: attendeeSummary } : {}),
      isAllDay,
      ...(seriesId
        ? {
            recurring: true,
            seriesId,
            nextOccurrence: startDate,
            ...(recurrence ? { recurrence } : {}),
          }
        : {}),
    },
    identity: { source: provider, externalId: recordId, url: url ?? null },
  });

  mergeSyncGraph(
    graph,
    participantsGraph(
      attendeeSummary.map((x) => ({
        email: x.email,
        ...(x.name ? { name: x.name } : {}),
      })),
      {
        ref,
        personRelation: RELATION_ATTENDED_BY,
        companyRelation: RELATION_RELATES_TO,
      }
    )
  );

  // The event is the item's own record; its people and companies are
  // extracted from it.
  markExtracted(graph, { source: provider, externalId: recordId }, ref);
  return { externalId: recordId, ref, graph, isAllDay };
}

// ── person / contact ────────────────────────────────────────────────────────────

export interface ContactShapeResult {
  externalId: string;
  graph: SyncGraph;
}

/**
 * A contact is a `person`. Its upsert identity is the provider record id, so a
 * re-sync hits the external link exactly; WITH an email it shares the
 * `person:<email>` ref with the same address seen on events and threads, so a
 * run folds them together. CONFIDENCE GATE: neither an email nor a phone = no
 * strong identity signal (it could only merge on a name), so it is skipped.
 */
export function writeContactShape(
  mapping: ContactMapping,
  item: unknown,
  provider: string
): ContactShapeResult | ShapeSkip {
  const r = mapping.record;
  const externalId = readText(item, r.id);
  if (!externalId) return { skip: SKIP_REASONS.incomplete };
  const ruled = skippedByRule(item, r.skipWhen);
  if (ruled) return ruled;

  const email = readText(item, r.email)?.toLowerCase();
  const phone = readText(item, r.phone);
  if (!email && !phone) return { skip: SKIP_REASONS.noIdentity };

  const name = readText(item, r.name);
  const jobTitle = readText(item, r.jobTitle);
  const url = readText(item, r.url);

  const graph = emptySyncGraph();
  if (email) {
    // Person + company/works_at from the shared participant rules first…
    mergeSyncGraph(
      graph,
      participantsGraph([{ email, ...(name ? { name } : {}) }])
    );
  }
  // …then the contact record itself under the same ref, whose provider identity
  // replaces the derived email identity on merge.
  mergeSyncGraph(graph, {
    entities: [
      {
        ref: email ? personRef(email) : `contact:${externalId}`,
        profileSlug: "person",
        title: name || email?.split("@")[0] || phone || "Unknown contact",
        properties: {
          ...(email ? { email } : {}),
          ...(phone ? { phone } : {}),
          ...(jobTitle ? { jobTitle } : {}),
          ...(r.idProperty ? { [r.idProperty]: externalId } : {}),
          source: provider,
        },
        identity: { source: provider, externalId, url: url ?? null },
      },
    ],
    relations: [],
  });
  // The contact's person is the item's own record; its company is extracted.
  markExtracted(
    graph,
    { source: provider, externalId },
    email ? personRef(email) : `contact:${externalId}`
  );
  return { externalId, graph };
}

// ── person / correspondents ─────────────────────────────────────────────────────

/** What the correspondent rules read from ONE thread's messages. */
interface ThreadPeople {
  /** The thread has a message the owner wrote. */
  ownerWrote: boolean;
  /** The owner's own addresses (the `from` of the messages they wrote). */
  own: Set<string>;
  /**
   * Every other address of the thread (never the owner's, never an automated
   * sender), with the index of the LAST message it appears in.
   */
  people: Map<string, { participant: Participant; lastIndex: number }>;
  /** Latest message time in the thread (ms). */
  lastMessageMs: number | null;
}

/** A message time: epoch milliseconds (Gmail `internalDate`) or a date string. */
function messageTimeMs(raw: unknown): number | null {
  if (typeof raw === "number") return Number.isFinite(raw) ? raw : null;
  if (typeof raw !== "string" || !raw.trim()) return null;
  const n = Number(raw);
  if (Number.isFinite(n)) return n;
  const parsed = Date.parse(raw);
  return Number.isFinite(parsed) ? parsed : null;
}

/**
 * The correspondent rules every thread shape shares: the owner's addresses
 * (the `from` of the messages `fromSelf`) are never a participant, automated
 * senders are dropped, a name seen later fills an address seen bare.
 */
function readThreadPeople(
  messages: readonly unknown[],
  m: CorrespondentsMapping["record"]["message"]
): ThreadPeople {
  const sent = messages.filter((msg) => conditionHolds(msg, m.fromSelf));
  const own = new Set<string>();
  for (const msg of sent) {
    for (const p of parseAddressList(readRawString(msg, m.from))) {
      own.add(p.email);
    }
  }
  const people = new Map<
    string,
    { participant: Participant; lastIndex: number }
  >();
  let lastMessageMs: number | null = null;
  messages.forEach((msg, index) => {
    if (m.time) {
      const ms = messageTimeMs(readPath(msg, m.time));
      if (ms !== null && (lastMessageMs === null || ms > lastMessageMs)) {
        lastMessageMs = ms;
      }
    }
    for (const path of m.addresses) {
      for (const p of parseAddressList(readRawString(msg, path))) {
        if (own.has(p.email) || isAutomatedAddress(p.email)) continue;
        const prior = people.get(p.email);
        const participant =
          prior && (prior.participant.name || !p.name) ? prior.participant : p;
        people.set(p.email, { participant, lastIndex: index });
      }
    }
  });
  return { ownerWrote: sent.length > 0, own, people, lastMessageMs };
}

export interface CorrespondentsShapeResult {
  externalId: string;
  graph: SyncGraph;
  /** Latest message time in the thread (ms), for the run's cursor. */
  lastMessageMs: number | null;
}

/**
 * The people of a message thread. RELEVANCE, cheap signals before any LLM:
 * only threads the owner took part in (a message `fromSelf`); the owner's own
 * addresses (the `from` of those messages) are never a participant; automated
 * senders are dropped. The thread itself is not materialized here: a tool
 * that has the thread's messages declares `channel/thread`, which lands it.
 */
export function writeCorrespondentsShape(
  mapping: CorrespondentsMapping,
  item: unknown,
  provider: string
): CorrespondentsShapeResult | ShapeSkip {
  const r = mapping.record;
  const externalId = readText(item, r.id);
  if (!externalId) return { skip: SKIP_REASONS.incomplete };
  const ruled = skippedByRule(item, r.skipWhen);
  if (ruled) return ruled;
  const thread = readThreadPeople(readList(item, r.messages), r.message);
  if (!thread.ownerWrote) return { skip: SKIP_REASONS.notAParticipant };

  const graph = emptySyncGraph();
  mergeSyncGraph(
    graph,
    participantsGraph([...thread.people.values()].map((x) => x.participant))
  );
  // No record of the thread in the pod: its people are extracted from an
  // item the pod does not hold.
  markExtracted(graph, { source: provider, externalId });
  return { externalId, graph, lastMessageMs: thread.lastMessageMs };
}

// ── channel / thread ────────────────────────────────────────────────────────────

export interface ThreadShapeResult {
  externalId: string;
  /** The thread's own record: a channel with its messages. */
  record: SyncChannelRecord;
  /** `records` = [record]; its correspondents, each extracted from a message. */
  graph: SyncGraph;
  /** Latest message time in the thread (ms), for the run's cursor. */
  lastMessageMs: number | null;
}

/**
 * A conversation lands FIRST as its own record (founder rule, 17 Dec 2026): a
 * channel keyed by the thread, holding every message (direction from
 * `fromSelf`, sender, time, and the body the full-content read returned,
 * joined by message id; `null` when the run read no body). Every thread is a
 * record; the person's intake rules are what leave one out.
 *
 * Its people are extracted by the correspondent rules (only from a thread the
 * owner wrote in), each from the LAST message it appears in: that message's
 * write heads the chain the person's write joins.
 *
 * `counterparts` = who the conversation is with: the other people of a thread
 * the owner wrote in, else the senders (a thread the owner only received).
 */
export function writeThreadShape(
  mapping: ThreadMapping,
  item: unknown,
  _provider: string
): ThreadShapeResult | ShapeSkip {
  const r = mapping.record;
  const m = r.message;
  const externalId = readText(item, r.id);
  if (!externalId) return { skip: SKIP_REASONS.incomplete };
  const ruled = skippedByRule(item, r.skipWhen);
  if (ruled) return ruled;

  const messages = readList(item, r.messages);
  const bodies = new Map<string, string>();
  for (const b of readList(item, r.bodies.list)) {
    const id = readText(b, r.bodies.id);
    const text = readPath(b, r.bodies.text);
    if (id && typeof text === "string") bodies.set(id, text);
  }

  const thread = readThreadPeople(messages, m);
  const recordMessages: SyncChannelMessage[] = [];
  const messageIds: (string | null)[] = [];
  const subjects = new Map<string, string>();
  let title: string | undefined;
  for (const msg of messages) {
    const id = readText(msg, m.id) ?? null;
    messageIds.push(id);
    const subject = readText(msg, m.subject);
    title ??= subject;
    if (!id) continue;
    if (subject) subjects.set(id, subject);
    const ms = m.time ? messageTimeMs(readPath(msg, m.time)) : null;
    const sender = parseAddressList(readRawString(msg, m.from))[0] ?? null;
    recordMessages.push({
      externalId: id,
      text: bodies.get(id) ?? null,
      sentAt: ms === null ? null : new Date(ms).toISOString(),
      direction: conditionHolds(msg, m.fromSelf) ? "outbound" : "inbound",
      sender,
    });
  }
  if (recordMessages.length === 0) return { skip: SKIP_REASONS.incomplete };

  const counterparts = thread.ownerWrote
    ? [...thread.people.values()].map((x) => x.participant)
    : dedupeByEmail(
        recordMessages
          .filter((x) => x.direction === "inbound" && x.sender)
          .map((x) => x.sender!)
          .filter((p) => !isAutomatedAddress(p.email))
      );

  const record: SyncChannelRecord = {
    source: r.source,
    externalId,
    title:
      title ||
      (counterparts.length === 1
        ? counterparts[0]!.name || counterparts[0]!.email
        : "(no subject)"),
    messages: recordMessages,
    counterparts,
  };

  const graph = emptySyncGraph();
  graph.records = [record];
  // Each message whose body was read is ALSO a record of its own (L2, design
  // ef365da9 D3), extracted from the message it is: it joins that message's
  // chain. A message with no body read lands no channel row yet, so no mail.
  for (const msg of recordMessages) {
    if (msg.text !== null) {
      graph.entities.push(
        mailEntity(record, msg, subjects.get(msg.externalId))
      );
    }
  }
  if (thread.ownerWrote) {
    for (const { participant, lastIndex } of thread.people.values()) {
      // The last message it appears in that has an id (an id-less message is
      // not written, so it heads no chain).
      let from = lastIndex;
      while (from >= 0 && !messageIds[from]) from -= 1;
      const person = participantsGraph([participant]);
      markExtracted(
        person,
        from >= 0
          ? channelMessageKey(record, messageIds[from]!)
          : { source: r.source, externalId }
      );
      mergeSyncGraph(graph, person);
    }
  }
  return { externalId, record, graph, lastMessageMs: thread.lastMessageMs };
}

/** One message as its mail record (the kind `mail`, keyed by the provider's message id). */
function mailEntity(
  record: SyncChannelRecord,
  msg: SyncChannelMessage,
  subject: string | undefined
): SyncGraphEntity {
  const properties: Record<string, unknown> = {
    body: msg.text,
    provider: record.source,
    externalId: msg.externalId,
    threadId: record.externalId,
    direction: msg.direction,
  };
  if (msg.sender) {
    properties.from = msg.sender.email;
    if (msg.sender.name) properties.fromName = msg.sender.name;
  }
  if (msg.sentAt) properties.sentAt = msg.sentAt;
  return {
    ref: `mail:${msg.externalId}`,
    profileSlug: "mail",
    title: subject || "(no subject)",
    properties,
    identity: { source: record.source, externalId: msg.externalId, url: null },
    extractedFrom: channelMessageKey(record, msg.externalId),
  };
}

function dedupeByEmail(list: Participant[]): Participant[] {
  const byEmail = new Map<string, Participant>();
  for (const p of list) {
    const prior = byEmail.get(p.email);
    if (!prior || (!prior.name && p.name)) byEmail.set(p.email, p);
  }
  return [...byEmail.values()];
}

// ── record / declared ───────────────────────────────────────────────────────────

/** Text bounded to `max` characters (never half a surrogate pair). */
function boundedText(value: string, max: number): string {
  return value.length <= max ? value : Array.from(value).slice(0, max).join("");
}

export function declaredRecordRef(kind: string, externalId: string): string {
  return `record:${kind}:${externalId}`;
}

/** The declared value type of each property of the target kind, by slug. */
export type DeclaredValueTypes = ReadonlyMap<string, DeclaredValueType>;

/**
 * ANY kind a declaration names. The record is written as the declared kind,
 * identified by `<kind>:<provider id>` (one provider id may name a playlist and
 * a track), with ONLY the properties the declaration lists, each converted
 * STRICTLY to the type the kind declares for it (`valueTypes`; text when the
 * types are not known): a value that does not convert is left out, never
 * guessed. A record with no id or no title is skipped, never written half.
 * No AI, no inference: a fixed field mapping.
 */
export function writeDeclaredRecordShape(
  mapping: DeclaredRecordMapping,
  item: unknown,
  provider: string,
  valueTypes?: DeclaredValueTypes
): { externalId: string; graph: SyncGraph } | ShapeSkip {
  const r = mapping.record;
  const id = readText(item, r.id);
  const title = readText(item, r.title);
  if (!id || id.length > DECLARED_RECORD_LIMITS.idChars || !title) {
    return { skip: SKIP_REASONS.incomplete };
  }
  const ruled = skippedByRule(item, r.skipWhen);
  if (ruled) return ruled;

  const properties: Record<string, unknown> = {};
  for (const [slug, source] of Object.entries(r.properties)) {
    const value = convertDeclaredValue(
      readPropertyValue(item, source),
      // A scaled value is a number; the other forms are text until typed.
      valueTypes?.get(slug) ?? (isScaledSource(source) ? "number" : "string")
    );
    if (value !== undefined) {
      properties[slug] =
        typeof value === "string"
          ? boundedText(value, DECLARED_RECORD_LIMITS.textChars)
          : value;
    }
  }
  const url = readText(item, r.url);
  const externalId = `${r.kind}:${id}`;
  // The universal codes the record carries, as signal values: a code that is
  // not there or is malformed is left out, never used to match.
  const sameAs = [
    ...new Set(
      (r.sameAs ?? []).flatMap((c) => {
        const value = sameAsSignalValue(
          r.kind,
          c.scheme,
          readText(item, c.path)
        );
        return value ? [value] : [];
      })
    ),
  ];
  const graph = emptySyncGraph();
  graph.entities.push({
    ref: declaredRecordRef(r.kind, id),
    profileSlug: r.kind,
    title: boundedText(title, DECLARED_RECORD_LIMITS.titleChars),
    properties,
    identity: { source: provider, externalId, url: url ?? null },
    ...(sameAs.length > 0 ? { sameAs } : {}),
  });
  return { externalId, graph };
}

// ── Dispatch ────────────────────────────────────────────────────────────────────

/** One record through its mapping's writer: what it wrote, or why it did not. */
export function writeShape(
  mapping: SyncKindMapping,
  item: unknown,
  provider: string,
  valueTypes?: DeclaredValueTypes
): { graph: SyncGraph } | ShapeSkip {
  switch (mapping.form) {
    case "record":
      return writeEventShape(mapping, item, provider);
    case "contact":
      return writeContactShape(mapping, item, provider);
    case "correspondents":
      return writeCorrespondentsShape(mapping, item, provider);
    case "thread":
      return writeThreadShape(mapping, item, provider);
    case "declared":
      return writeDeclaredRecordShape(mapping, item, provider, valueTypes);
  }
}

/** The profiles a mapping's writer produces, and the subset it can open upstream. */
export function shapeProfiles(mapping: SyncKindMapping): {
  profileSlugs: string[];
  openableProfileSlugs: string[];
} {
  switch (mapping.form) {
    case "record":
      return {
        profileSlugs: ["event", "person", "company"],
        openableProfileSlugs: mapping.record.url ? ["event"] : [],
      };
    case "contact":
      return {
        profileSlugs: ["person", "company"],
        openableProfileSlugs: mapping.record.url ? ["person"] : [],
      };
    case "correspondents":
      return { profileSlugs: ["person", "company"], openableProfileSlugs: [] };
    case "thread":
      return {
        profileSlugs: ["mail", "person", "company"],
        openableProfileSlugs: [],
      };
    case "declared":
      return {
        profileSlugs: [mapping.record.kind],
        openableProfileSlugs: mapping.record.url ? [mapping.record.kind] : [],
      };
  }
}

/** Whether a mapping's items land as their own channel records (`SyncGraph.records`). */
export function writesChannelRecords(mapping: SyncKindMapping): boolean {
  return mapping.form === "thread";
}
