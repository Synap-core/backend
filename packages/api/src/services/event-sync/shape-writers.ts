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
  type ContactMapping,
  type CorrespondentsMapping,
  type EventMapping,
  type MappingCondition,
  type SyncKindMapping,
} from "./sync-mapping.js";
import {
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
  type SyncGraph,
} from "./sync-graph.js";
import { SKIP_REASONS } from "./sync-skips.js";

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

  const ref = eventShapeRef(externalId);
  const graph = emptySyncGraph();
  graph.entities.push({
    ref,
    profileSlug: "event",
    title,
    properties: {
      ...(r.idProperty ? { [r.idProperty]: externalId } : {}),
      source: provider,
      startDate,
      ...(endDate ? { endDate } : {}),
      ...(location ? { location } : {}),
      ...(calendarLink ? { calendarLink } : {}),
      ...(description ? { description } : {}),
      ...(attendeeSummary.length > 0 ? { attendees: attendeeSummary } : {}),
      isAllDay,
    },
    identity: { source: provider, externalId, url: url ?? null },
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
  markExtracted(graph, { source: provider, externalId }, ref);
  return { externalId, ref, graph, isAllDay };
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
 * senders are dropped. The thread itself is not materialized here (W3b: the
 * `channel` shape).
 */
export function writeCorrespondentsShape(
  mapping: CorrespondentsMapping,
  item: unknown,
  provider: string
): CorrespondentsShapeResult | ShapeSkip {
  const r = mapping.record;
  const m = r.message;
  const externalId = readText(item, r.id);
  if (!externalId) return { skip: SKIP_REASONS.incomplete };
  const ruled = skippedByRule(item, r.skipWhen);
  if (ruled) return ruled;
  const messages = readList(item, r.messages);

  const sent = messages.filter((msg) => conditionHolds(msg, m.fromSelf));
  if (sent.length === 0) return { skip: SKIP_REASONS.notAParticipant };

  const own = new Set<string>();
  for (const msg of sent) {
    for (const p of parseAddressList(readRawString(msg, m.from))) {
      own.add(p.email);
    }
  }

  const byEmail = new Map<string, Participant>();
  let lastMessageMs: number | null = null;
  for (const msg of messages) {
    if (m.time) {
      const ms = Number(readPath(msg, m.time));
      if (
        Number.isFinite(ms) &&
        (lastMessageMs === null || ms > lastMessageMs)
      ) {
        lastMessageMs = ms;
      }
    }
    for (const path of m.addresses) {
      for (const p of parseAddressList(readRawString(msg, path))) {
        if (own.has(p.email) || isAutomatedAddress(p.email)) continue;
        const prior = byEmail.get(p.email);
        if (!prior || (!prior.name && p.name)) byEmail.set(p.email, p);
      }
    }
  }

  const graph = emptySyncGraph();
  mergeSyncGraph(graph, participantsGraph([...byEmail.values()]));
  // GAP (mail-as-records slice): the thread has no record of its own yet, so
  // its people are extracted from an item the pod does not hold.
  markExtracted(graph, { source: provider, externalId });
  return { externalId, graph, lastMessageMs };
}

// ── Dispatch ────────────────────────────────────────────────────────────────────

/** One record through its mapping's writer: what it wrote, or why it did not. */
export function writeShape(
  mapping: SyncKindMapping,
  item: unknown,
  provider: string
): { graph: SyncGraph } | ShapeSkip {
  switch (mapping.form) {
    case "record":
      return writeEventShape(mapping, item, provider);
    case "contact":
      return writeContactShape(mapping, item, provider);
    case "correspondents":
      return writeCorrespondentsShape(mapping, item, provider);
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
  }
}
