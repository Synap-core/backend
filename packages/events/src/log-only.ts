/**
 * THE DOOR of a record nobody reacts to: the `events` row itself is the write.
 *
 *   await recordLogOnly(tx, { type: "file.sent", … });   // with a write
 *   await recordLogOnly(db, { type: "file.sent", … });   // on its own
 *
 * It takes only a type the catalog binds to `reach: "log"`, a family of them
 * (`*.send.completed`), or a proposal's `.requested` line, which no reactor can
 * hear (a fan-out only ever names `.completed`). A type somebody hears is
 * refused, by the compiler and again here: owe it (`oweEvent`), or its rules
 * and webhooks go silent.
 *
 * One insert on the handle it is given: a caller with a write passes its
 * transaction, so the two commit together. It throws; a caller whose own act
 * must survive a lost record catches it and logs an error naming the type.
 */
import {
  events,
  getRequestGrant,
  reportedModelColumns,
  type db,
} from "@synap/database";
import type { SynapEventSource } from "@synap-core/core";
import { randomUUID } from "node:crypto";
import { OperationalEventTypes } from "./event-types.js";

type Catalog = typeof OperationalEventTypes;
type LoggedEntry = Extract<Catalog[keyof Catalog], { reach: "log" }>;
/** `*.send.completed` reads as any `<channel>.send.completed`. */
type InFamily<T extends string> = T extends `*.${infer Rest}`
  ? `${string}.${Rest}`
  : T;

/** The types this door takes. */
export type LogOnlyEventType =
  InFamily<LoggedEntry["type"]> | `${string}.requested`;

export interface LogOnlyRecord {
  type: LogOnlyEventType;
  subjectType: string;
  subjectId: string;
  /** The person the record is about or for (the read floor). */
  userId: string;
  data: Record<string, unknown>;
  workspaceId?: string | null;
  sessionId?: string | null;
  /** The agent that acted: also flags the row as an agent's. */
  agentUserId?: string | null;
  proposalId?: string | null;
  correlationId?: string | null;
  metadata?: Record<string, unknown>;
  /** Default `"api"`. */
  source?: SynapEventSource;
}

const REACH: ReadonlyMap<string, string> = new Map(
  Object.values(
    OperationalEventTypes as Record<string, { type: string; reach: string }>
  ).map((e) => [e.type, e.reach])
);

/** Why this door refuses a type, or null. */
function logOnlyRefusal(type: string): string | null {
  const reach =
    REACH.get(type) ?? REACH.get(`*.${type.split(".").slice(1).join(".")}`);
  if (reach === "log") return null;
  if (reach === undefined && type.endsWith(".requested")) return null;
  return reach === undefined
    ? `"${type}" is not in the fact catalog: add it to logged-event-types.ts if nobody reacts to it.`
    : `"${type}" is heard (reach "${reach}"): owe it with oweEvent in its write's transaction.`;
}

/** Write one record; returns the row's id and time. */
export async function recordLogOnly(
  on: Pick<typeof db, "insert">,
  record: LogOnlyRecord
): Promise<{ id: string; at: Date }> {
  const refusal = logOnlyRefusal(record.type);
  if (refusal) throw new Error(`recordLogOnly refused: ${refusal}`);
  const row = { id: randomUUID(), at: new Date() };
  await on.insert(events).values({
    id: row.id,
    timestamp: row.at,
    type: record.type,
    subjectType: record.subjectType,
    subjectId: record.subjectId,
    userId: record.userId,
    data: record.data,
    metadata: record.metadata ?? {},
    source: record.source ?? "api",
    workspaceId: record.workspaceId ?? null,
    sessionId: record.sessionId ?? null,
    proposalId: record.proposalId ?? null,
    correlationId: record.correlationId ?? null,
    agentUserId: record.agentUserId ?? null,
    isAgent: record.agentUserId ? true : null,
    // The app whose key made the request, and the model its client reported.
    appId: getRequestGrant()?.clientId ?? null,
    ...reportedModelColumns({}),
  });
  return row;
}
