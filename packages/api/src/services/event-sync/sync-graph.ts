/**
 * The connection-sync GRAPH — the one shape every sync-kind mapper produces
 * (PURE; no I/O).
 *
 * A mapper turns a page of provider records into entities + relations keyed by
 * STABLE refs, so the same real-world subject seen twice in a run (an attendee on
 * two events, a correspondent on ten threads, a contact who also emailed) folds
 * into ONE entity before anything is written:
 *   - `person:<email>`        — a person is identified by their address
 *   - `company:<domain>`      — an organization by its corporate email domain
 *   - `event:<googleEventId>` / `contact:<resourceName>` — provider records
 *
 * The runner then lands the merged graph either as ONE grouped `import.graph`
 * proposal (first run) or through `EntityUpsertService` (steady, rule = auto).
 * Both need the same two facts per entity, carried here: WHICH upsert identity
 * (source + externalId, the `entity_external_links` key) and WHERE the record
 * lives upstream (`url`, null when the provider gives none — never guessed).
 */

import {
  emailDomain,
  isCorporateDomain,
  companyNameFromDomain,
} from "../../utils/email-domain.js";
import type { CompositeProposalOperation } from "@synap-core/types/proposals";
import {
  EVENT_KIND,
  eventStartOf,
  eventTitleKey,
  sameEventStart,
  type EventStart,
} from "../duplicates/event-identity.js";

/** Upsert identity of one entity: the `entity_external_links` (provider, externalId) key. */
export interface SyncIdentity {
  source: string;
  externalId: string;
  /** Where the record lives upstream; null when the provider exposes no link. */
  url: string | null;
  /**
   * Set on a record folded onto another by a shared universal code
   * (`foldSameAsTwins`): its link only FILLS what the first record left
   * empty, it never owns a value (`declared-record-kinds.ts`).
   */
  fillOnly?: true;
}

export interface SyncGraphEntity {
  ref: string;
  profileSlug: string;
  title: string;
  properties: Record<string, unknown>;
  identity: SyncIdentity;
  /**
   * More upstream records that are this same entity (`foldEventTwins`): each is
   * linked to it on write, so a later sync of any of them finds it.
   */
  alsoIdentities?: SyncIdentity[];
  /**
   * The universal codes the record carries, as identity-signal values
   * (`same-as.ts`): another record of the same kind holding one is the same
   * record. Absent = none.
   */
  sameAs?: string[];
  /**
   * The raw item this entity was EXTRACTED from (an event's attendee, a
   * thread's correspondent, a contact's company). Absent = the entity IS an
   * item's own record (founder rule, 17 Dec 2026: every imported item lands
   * first as its own record, and what is extracted from it links back to it).
   */
  extractedFrom?: SyncItemKey;
}

/** An upstream item, as its record's identity names it. */
export interface SyncItemKey {
  source: string;
  externalId: string;
}

/**
 * Mark every entity of ONE item's graph as extracted from that item, except
 * the item's own record (`ownRef`; none when the item has no record yet).
 */
export function markExtracted(
  graph: SyncGraph,
  item: SyncItemKey,
  ownRef?: string
): SyncGraph {
  for (const e of graph.entities) {
    if (e.ref !== ownRef && !e.extractedFrom) {
      e.extractedFrom = { source: item.source, externalId: item.externalId };
    }
  }
  return graph;
}

export interface SyncGraphRelation {
  sourceRef: string;
  targetRef: string;
  type: string;
}

export interface SyncGraph {
  entities: SyncGraphEntity[];
  relations: SyncGraphRelation[];
  /**
   * Items whose own record is a CHANNEL with its messages, not an entity (a
   * mail thread: decision D1 of plan 8b0929c2). Landed before the entities, so
   * what is extracted from a message can name its chain. Absent = none.
   */
  records?: SyncChannelRecord[];
}

/** One message of a channel record. */
export interface SyncChannelMessage {
  /** The provider's message id: the message's dedup key in its channel. */
  externalId: string;
  /**
   * Its body as the full-content read returned it ("" for a message with no
   * text part). `null` = its body was not read: it is not written (a later
   * run that reads it lands it).
   */
  text: string | null;
  /** When it was sent (ISO), when the provider says. */
  sentAt: string | null;
  /** `outbound` = the connection's owner wrote it. */
  direction: "inbound" | "outbound";
  /** Who wrote it, as its header names them. */
  sender: Participant | null;
}

/**
 * An item that lands as an EXTERNAL channel (keyed by `source` + `externalId`,
 * the channel's provider tag and the provider's thread id) holding its
 * messages, oldest first.
 */
export interface SyncChannelRecord {
  source: string;
  externalId: string;
  title: string;
  messages: SyncChannelMessage[];
  /**
   * The people on the other side (never the owner, never an automated
   * sender). Exactly one: the channel is bound to that person once they land.
   * More: a group conversation, bound to no one.
   */
  counterparts: Participant[];
}

/** The item key a channel record's message is extracted from. */
export function channelMessageKey(
  record: Pick<SyncChannelRecord, "source">,
  messageExternalId: string
): SyncItemKey {
  return { source: record.source, externalId: messageExternalId };
}

// Relation-def slugs (default-relation-defs.ts). Never invented here.
export const RELATION_ATTENDED_BY = "attended_by";
export const RELATION_RELATES_TO = "relates_to";
export const RELATION_WORKS_AT = "works_at";

/** Source tags for identities that are not a provider record id. */
export const EMAIL_IDENTITY_SOURCE = "email";
export const DOMAIN_IDENTITY_SOURCE = "domain";

export function emptySyncGraph(): SyncGraph {
  return { entities: [], relations: [] };
}

export function personRef(email: string): string {
  return `person:${email.trim().toLowerCase()}`;
}

export function companyRef(domain: string): string {
  return `company:${domain}`;
}

/**
 * Fold `next` into `into` IN PLACE by ref. The first entity for a ref keeps its
 * title; properties are filled (never overwritten) from later sightings; a
 * provider identity (a real record link) replaces an email/domain identity, since
 * it is the stronger thing to link. Relations dedup on (source, target, type).
 */
export function mergeSyncGraph(into: SyncGraph, next: SyncGraph): SyncGraph {
  const byRef = new Map(into.entities.map((e) => [e.ref, e]));
  for (const e of next.entities) {
    const prior = byRef.get(e.ref);
    if (!prior) {
      const copy = { ...e, properties: { ...e.properties } };
      into.entities.push(copy);
      byRef.set(e.ref, copy);
      continue;
    }
    if (isSeriesOccurrence(prior) && isSeriesOccurrence(e)) {
      foldSeriesOccurrence(prior, e);
    }
    for (const [k, v] of Object.entries(e.properties)) {
      if (prior.properties[k] === undefined) prior.properties[k] = v;
    }
    if (e.sameAs?.length) {
      prior.sameAs = [...new Set([...(prior.sameAs ?? []), ...e.sameAs])];
    }
    if (isDerivedIdentity(prior.identity) && !isDerivedIdentity(e.identity)) {
      prior.identity = e.identity;
    }
    // An item's own record wins over the same entity extracted elsewhere.
    if (prior.extractedFrom && !e.extractedFrom) delete prior.extractedFrom;
  }
  const seen = new Set(into.relations.map(relationKey));
  for (const r of next.relations) {
    const k = relationKey(r);
    if (seen.has(k)) continue;
    seen.add(k);
    into.relations.push(r);
  }
  // A channel record is one item: the first read of it is kept.
  if (next.records?.length) {
    const records = (into.records ??= []);
    const held = new Set(records.map(recordKey));
    for (const r of next.records) {
      if (held.has(recordKey(r))) continue;
      held.add(recordKey(r));
      records.push(r);
    }
  }
  return into;
}

// ── Series: one record per recurring event (Sources wave 9783abbc, defect 9) ──

/**
 * An occurrence of a series as its shape writer lands it: the series' own
 * record (`properties.recurring`, `seriesId`), dated by `nextOccurrence`.
 * Every occurrence of one series carries the same ref, so they fold here.
 */
function isSeriesOccurrence(e: SyncGraphEntity): boolean {
  return (
    e.properties.recurring === true && typeof e.properties.seriesId === "string"
  );
}

/** The properties that belong to ONE occurrence: the series shows its next one. */
const OCCURRENCE_PROPERTIES = [
  "startDate",
  "endDate",
  "nextOccurrence",
  "isAllDay",
  "location",
  "calendarLink",
  "description",
] as const;

/**
 * Which of two occurrence dates a series shows (founder default 5): the next
 * upcoming one; when none is upcoming, the latest past one. `a` wins a tie,
 * and an unreadable date never wins over a readable one.
 */
export function pickNextOccurrence(
  a: unknown,
  b: unknown,
  now: number = Date.now()
): "a" | "b" {
  const ta = typeof a === "string" ? Date.parse(a) : Number.NaN;
  const tb = typeof b === "string" ? Date.parse(b) : Number.NaN;
  if (Number.isNaN(tb)) return "a";
  if (Number.isNaN(ta)) return "b";
  const aUpcoming = ta >= now;
  const bUpcoming = tb >= now;
  if (aUpcoming && bUpcoming) return tb < ta ? "b" : "a";
  if (aUpcoming !== bUpcoming) return bUpcoming ? "b" : "a";
  return tb > ta ? "b" : "a";
}

/**
 * Fold one more occurrence of a series into the series' record IN PLACE: it
 * shows the occurrence `pickNextOccurrence` keeps (its dates, place and link),
 * and its attendees are everyone who attends any occurrence read.
 */
export function foldSeriesOccurrence(
  into: SyncGraphEntity,
  next: SyncGraphEntity,
  now: number = Date.now()
): void {
  const attendees = unionAttendees(
    into.properties.attendees,
    next.properties.attendees
  );
  if (
    pickNextOccurrence(
      into.properties.nextOccurrence,
      next.properties.nextOccurrence,
      now
    ) === "b"
  ) {
    for (const key of OCCURRENCE_PROPERTIES) {
      if (next.properties[key] === undefined) delete into.properties[key];
      else into.properties[key] = next.properties[key];
    }
    into.title = next.title;
    into.identity = { ...into.identity, url: next.identity.url };
  }
  if (attendees.length > 0) into.properties.attendees = attendees;
}

/** Attendee lists joined by email (the first sighting of each is kept). */
function unionAttendees(a: unknown, b: unknown): unknown[] {
  const out: unknown[] = [];
  const seen = new Set<string>();
  for (const list of [a, b]) {
    if (!Array.isArray(list)) continue;
    for (const x of list) {
      const email = (x as { email?: unknown } | null)?.email;
      const key = typeof email === "string" ? email.toLowerCase() : null;
      if (key && seen.has(key)) continue;
      if (key) seen.add(key);
      out.push(x);
    }
  }
  return out;
}

function recordKey(r: SyncChannelRecord): string {
  return `${r.source}:${r.externalId}`;
}

/**
 * Fold events that are the SAME event — same title, same start
 * (`event-identity.ts`) — into the first one, as a new graph. Two calendar
 * records of one event (a booking mirrored twice) would otherwise propose two
 * entities, and the second one's create meets the first as a twin when the
 * proposal is approved. The later record's identity rides on the first
 * (`alsoIdentities`), its relations move to the first's ref (deduped), and
 * properties fill as in `mergeSyncGraph`. Same title on another date is another
 * event and is kept. An event with no readable start is never folded.
 */
export function foldEventTwins(graph: SyncGraph): SyncGraph {
  const entities: SyncGraphEntity[] = [];
  const keptByTitle = new Map<
    string,
    Array<{ entity: SyncGraphEntity; start: EventStart }>
  >();
  const foldedInto = new Map<string, string>();
  for (const e of graph.entities) {
    const start =
      e.profileSlug === EVENT_KIND ? eventStartOf(e.properties) : null;
    if (!start) {
      entities.push(e);
      continue;
    }
    const title = eventTitleKey(e.title);
    const kept = keptByTitle.get(title) ?? [];
    const twin = kept.find((k) => sameEventStart(k.start, start));
    if (!twin) {
      const copy = { ...e, properties: { ...e.properties } };
      entities.push(copy);
      kept.push({ entity: copy, start });
      keptByTitle.set(title, kept);
      continue;
    }
    const into = twin.entity;
    for (const [k, v] of Object.entries(e.properties)) {
      if (into.properties[k] === undefined) into.properties[k] = v;
    }
    into.alsoIdentities = [
      ...(into.alsoIdentities ?? []),
      e.identity,
      ...(e.alsoIdentities ?? []),
    ];
    foldedInto.set(e.ref, into.ref);
  }
  if (foldedInto.size === 0) return graph;
  const relations: SyncGraphRelation[] = [];
  const seen = new Set<string>();
  for (const r of graph.relations) {
    const moved = {
      ...r,
      sourceRef: foldedInto.get(r.sourceRef) ?? r.sourceRef,
      targetRef: foldedInto.get(r.targetRef) ?? r.targetRef,
    };
    const k = relationKey(moved);
    if (seen.has(k)) continue;
    seen.add(k);
    relations.push(moved);
  }
  return {
    entities,
    relations,
    ...(graph.records ? { records: graph.records } : {}),
  };
}

/**
 * Fold records that are the SAME record — one kind, one universal code in
 * common (`same-as.ts`) — into the first one, as a new graph: two services'
 * records of one recording read in the same page would otherwise propose two
 * entities. The later record's identity rides on the first (`alsoIdentities`,
 * marked `fillOnly`: its link never owns a value), its relations move to the
 * first's ref (deduped), its properties only FILL what the first left empty,
 * and its codes join the first's. A record with no code is never folded.
 */
export function foldSameAsTwins(graph: SyncGraph): SyncGraph {
  const entities: SyncGraphEntity[] = [];
  /** `<kind>|<code>` → the kept record that holds it. */
  const keptByCode = new Map<string, SyncGraphEntity>();
  const foldedInto = new Map<string, string>();
  for (const e of graph.entities) {
    const twin = e.sameAs
      ?.map((code) => keptByCode.get(`${e.profileSlug}|${code}`))
      .find((kept) => kept !== undefined);
    if (!twin) {
      const copy = {
        ...e,
        properties: { ...e.properties },
        ...(e.sameAs ? { sameAs: [...e.sameAs] } : {}),
      };
      entities.push(copy);
      for (const code of copy.sameAs ?? []) {
        keptByCode.set(`${copy.profileSlug}|${code}`, copy);
      }
      continue;
    }
    for (const [k, v] of Object.entries(e.properties)) {
      if (twin.properties[k] === undefined) twin.properties[k] = v;
    }
    twin.alsoIdentities = [
      ...(twin.alsoIdentities ?? []),
      { ...e.identity, fillOnly: true },
      ...(e.alsoIdentities ?? []).map((id) => ({
        ...id,
        fillOnly: true as const,
      })),
    ];
    twin.sameAs = [...new Set([...(twin.sameAs ?? []), ...(e.sameAs ?? [])])];
    for (const code of twin.sameAs) {
      keptByCode.set(`${twin.profileSlug}|${code}`, twin);
    }
    foldedInto.set(e.ref, twin.ref);
  }
  if (foldedInto.size === 0) return graph;
  const relations: SyncGraphRelation[] = [];
  const seen = new Set<string>();
  for (const r of graph.relations) {
    const moved = {
      ...r,
      sourceRef: foldedInto.get(r.sourceRef) ?? r.sourceRef,
      targetRef: foldedInto.get(r.targetRef) ?? r.targetRef,
    };
    const k = relationKey(moved);
    if (seen.has(k)) continue;
    seen.add(k);
    relations.push(moved);
  }
  return {
    entities,
    relations,
    ...(graph.records ? { records: graph.records } : {}),
  };
}

/**
 * The approval verb a sync proposal carries for each record it CREATES: keep it
 * separate from a same-name record. The sync already settled identity when it
 * built the graph (external link, the kind's own match — an event's title +
 * start —, a strong signal) and pinned every match as `existingEntityId`, so a
 * name alone is not a reason to stop the approval: without this, the approval
 * refused the first create whose name an older record shared (a recurring
 * event's earlier date), and nothing of the import landed. Read by
 * `withProposedIdentityResolutions` (apply-approval.ts), keyed by op ref; a
 * reviewer's own choice for a ref still wins.
 */
export function separateSyncCreates(
  operations: readonly CompositeProposalOperation[]
): Record<string, { verb: "separate" }> {
  const byRef: Record<string, { verb: "separate" }> = {};
  for (const op of operations) {
    if (op.op !== "create_entity" || op.existingEntityId || !op.ref) continue;
    byRef[op.ref] = { verb: "separate" };
  }
  return byRef;
}

function isDerivedIdentity(id: SyncIdentity): boolean {
  return (
    id.source === EMAIL_IDENTITY_SOURCE || id.source === DOMAIN_IDENTITY_SOURCE
  );
}

function relationKey(r: SyncGraphRelation): string {
  return `${r.sourceRef}|${r.targetRef}|${r.type}`;
}

export interface Participant {
  email: string;
  name?: string;
}

/**
 * Local parts of automated senders. A first sync over mail must not mint a
 * person for every notification robot the user ever received from.
 */
const AUTOMATED_LOCAL_PART =
  /^(no-?reply|do-?not-?reply|notifications?|notify|mailer-daemon|postmaster|bounces?|alerts?|updates?|newsletters?)([+._-]|$)/i;

export function isAutomatedAddress(email: string): boolean {
  const local = email.split("@")[0] ?? "";
  return AUTOMATED_LOCAL_PART.test(local);
}

/**
 * Person (+ company for a corporate domain + `works_at`) for each participant,
 * optionally linked FROM an anchor entity (an event's `attended_by`). Refs are
 * email/domain keyed so the runner's merge collapses repeats across records.
 */
export function participantsGraph(
  participants: Participant[],
  anchor?: { ref: string; personRelation: string; companyRelation?: string }
): SyncGraph {
  const graph = emptySyncGraph();
  for (const p of participants) {
    const email = p.email.trim().toLowerCase();
    if (!email.includes("@")) continue;
    const pRef = personRef(email);
    mergeSyncGraph(graph, {
      entities: [
        {
          ref: pRef,
          profileSlug: "person",
          title: p.name?.trim() || email.split("@")[0] || "Unknown contact",
          properties: { email, source: "google" },
          identity: {
            source: EMAIL_IDENTITY_SOURCE,
            externalId: email,
            url: null,
          },
        },
      ],
      relations: anchor
        ? [
            {
              sourceRef: anchor.ref,
              targetRef: pRef,
              type: anchor.personRelation,
            },
          ]
        : [],
    });

    const domain = emailDomain(email);
    if (domain && isCorporateDomain(domain)) {
      const cRef = companyRef(domain);
      const relations: SyncGraphRelation[] = [
        { sourceRef: pRef, targetRef: cRef, type: RELATION_WORKS_AT },
      ];
      if (anchor?.companyRelation) {
        relations.push({
          sourceRef: anchor.ref,
          targetRef: cRef,
          type: anchor.companyRelation,
        });
      }
      mergeSyncGraph(graph, {
        entities: [
          {
            ref: cRef,
            profileSlug: "company",
            title: companyNameFromDomain(domain),
            properties: { website: `https://${domain}`, source: "google" },
            identity: {
              source: DOMAIN_IDENTITY_SOURCE,
              externalId: domain,
              url: null,
            },
          },
        ],
        relations,
      });
    }
  }
  return graph;
}

/**
 * Parse an RFC 5322-ish address-list header (`From`/`To`/`Cc`):
 * `Jane Doe <jane@acme.io>, "Doe, John" <john@acme.io>, bare@x.com`.
 * Commas inside quotes or angle brackets do not split. Entries without an
 * address are dropped.
 */
export function parseAddressList(
  header: string | null | undefined
): Participant[] {
  if (!header) return [];
  const parts: string[] = [];
  let buf = "";
  let inQuote = false;
  let inAngle = false;
  for (const ch of header) {
    if (ch === '"') inQuote = !inQuote;
    else if (ch === "<" && !inQuote) inAngle = true;
    else if (ch === ">" && !inQuote) inAngle = false;
    if (ch === "," && !inQuote && !inAngle) {
      parts.push(buf);
      buf = "";
    } else {
      buf += ch;
    }
  }
  parts.push(buf);

  const out: Participant[] = [];
  for (const raw of parts) {
    const part = raw.trim();
    if (!part) continue;
    const angle = part.match(/^(.*)<([^>]+)>\s*$/);
    const email = (angle ? angle[2] : part).trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) continue;
    const name = angle
      ? angle[1]
          .trim()
          .replace(/^"(.*)"$/, "$1")
          .trim()
      : "";
    out.push({ email: email.toLowerCase(), ...(name ? { name } : {}) });
  }
  return out;
}
