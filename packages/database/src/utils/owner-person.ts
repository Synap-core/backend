/**
 * An agent's work belongs to the person it works for. A row an agent created
 * (`createdBy` = the agent user) is that person's row: the person can edit,
 * activate, pause or archive it (finding 50fd3e65, 2026-11-07: the founder
 * could not switch on two pod-wide automations their own agent proposed and
 * they approved).
 *
 * The person behind an agent is `users.createdByUserId` of a `userType =
 * 'agent'` row, the same reading the governance doors use
 * (`loadAgentOwner`, `governance-rules.ts`). This file is the one place that
 * turns "a row's owner" into "the person it stands for", so the write gate and
 * the automation run check cannot read it two ways.
 *
 * Two facts, two questions. `users.createdByUserId` is ACCOUNTABILITY (who
 * answers for the agent's rows; the readings above). `api_keys.linkedUserId` is
 * ACTING-FOR (whose person the agent's calls run as; {@link agentsActingFor}).
 * A pod-wide agent that serves every member (the Capture agent, the
 * Intelligence Service personas, a `podWide` key) is accountable to the person
 * who installed it but acts for nobody in particular.
 *
 * Membership and ownership diverge on purpose for an agent nobody owns: it
 * acts through NO membership ({@link membershipHolderIds}), while the rows it
 * writes are owned by the pod owner ({@link ownerAndActor}).
 */
import {
  and,
  asc,
  eq,
  inArray,
  isNull,
  ne,
  sql,
  type AnyColumn,
  type SQL,
} from "drizzle-orm";
import { apiKeys, podMembers, users } from "../schema/index.js";

type OwnerRow = {
  id: string;
  userType: string;
  createdByUserId: string | null;
};

/** The ONE reading of a users row as the person it stands for. */
function personOfRow(row: OwnerRow): string | null {
  return row.userType === "agent" ? (row.createdByUserId ?? null) : row.id;
}

/**
 * The person an owner id stands for:
 *  - a human user → itself;
 *  - an agent user → the human who created it, or `null` when nobody owns it;
 *  - no users row (a system owner) → `undefined`.
 *
 * A FAILED read throws; it never reads as "no person".
 */
export async function personOfOwner(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- any drizzle handle (db / tx)
  database: any,
  ownerId: string
): Promise<string | null | undefined> {
  const [owner] = (await database
    .select({
      id: users.id,
      userType: users.userType,
      createdByUserId: users.createdByUserId,
    })
    .from(users)
    .where(eq(users.id, ownerId))
    .limit(1)) as OwnerRow[];
  if (!owner) return undefined;
  return personOfRow(owner);
}

/**
 * Does `personId` own a row owned by `ownerId`: the owner themselves, or the
 * person an owning agent works for? The ONE spelling of "the owner, or an
 * agent working for them", with {@link ownedByPersonSql} its SQL twin. A
 * FAILED read throws; it never reads as "no".
 */
export async function ownedByPerson(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- any drizzle handle (db / tx)
  database: any,
  ownerId: string,
  personId: string | null | undefined
): Promise<boolean> {
  if (!personId) return false;
  if (ownerId === personId) return true;
  return (await personOfOwner(database, ownerId)) === personId;
}

/** Why a step cannot start an automation another person owns. */
export const SUB_AUTOMATION_OTHER_OWNER =
  "This step starts an automation that belongs to someone else, and it would run as them. Only your own automations can be started from a flow.";

/** Why a step cannot start an automation in a space its owner left. */
export const SUB_AUTOMATION_SPACE_LEFT =
  "This step starts an automation in a space its owner is no longer a member of.";

/**
 * Do two owner ids stand for the same person? The same id always does; else
 * both must resolve to one person (an agent stands for the human who created
 * it). An owner with no person (a system owner, an agent nobody owns) matches
 * only itself. One automation starting another (`sub_automation`) asks this:
 * the child runs as ITS owner, so only the same person's automations may be
 * started from a flow.
 */
export async function samePersonOwns(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- any drizzle handle (db / tx)
  database: any,
  ownerA: string,
  ownerB: string
): Promise<boolean> {
  if (ownerA === ownerB) return true;
  const [a, b] = await Promise.all([
    personOfOwner(database, ownerA),
    personOfOwner(database, ownerB),
  ]);
  return !!a && a === b;
}

/**
 * {@link ownedByPerson} in SQL, for a read or write over many rows:
 * `ownerColumn` is `personId` or one of the agents `personId` created.
 */
export function ownedByPersonSql(
  ownerColumn: AnyColumn,
  personId: string
): SQL {
  return sql`(${ownerColumn} = ${personId} or ${ownerColumn} in (select ${users.id} from ${users} where ${users.userType} = 'agent' and ${users.createdByUserId} = ${personId}))`;
}

/**
 * The person and the agents they created, as one set for `x IN (...)`: read
 * once, however often `x` is. Spelled with raw names so a relational read
 * (`findMany`, which moves every drizzle column of its condition onto its own
 * table) keeps it on `users`.
 */
export function personAndTheirAgentsSql(personId: string): SQL {
  return sql`(
      SELECT ${personId}::text
      UNION ALL
      SELECT u.id FROM users u
      WHERE u.user_type = 'agent' AND u.created_by_user_id = ${personId}
    )`;
}

/**
 * The ids read as a PERSON: a `users` row whose type is not `agent`. A person's
 * holder set is exactly itself (the subquery below yields `{userId}` for any
 * row that is not an agent), and a user's type never changes, so once read
 * here `membershipHolderIds` names the person as a literal instead of the
 * subquery. Each subquery costs Postgres planning on every statement that
 * carries it, and the api's statements are never prepared, so nothing
 * amortises it: the channel read floor carries 29 of them, and naming the
 * person instead cut its planning on a live pod from 26-42 ms to 11-18 ms.
 * An agent, an unknown id and a column keep the subquery: an agent's holders
 * follow its live keys, which do change.
 */
const knownPersons = new Set<string>();
const learning = new Set<string>();
const KNOWN_PERSONS_MAX = 10_000;

type PersonLookup = (userId: string) => Promise<boolean>;
let lookupPerson: PersonLookup | undefined;

/**
 * Let `membershipHolderIds` learn which ids are persons, through `database`.
 * Called once by a server process at boot; without it every holder set stays
 * the subquery.
 */
export function registerPersonLookup(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- any drizzle handle (db / tx)
  database: any
): void {
  lookupPerson = async (userId) => {
    const [row] = (await database
      .select({ userType: users.userType })
      .from(users)
      .where(eq(users.id, userId))
      .limit(1)) as Array<{ userType: string }>;
    return row !== undefined && row.userType !== "agent";
  };
}

/** Forget every learned person and the lookup (tests). */
export function resetKnownPersons(): void {
  knownPersons.clear();
  learning.clear();
  lookupPerson = undefined;
}

/**
 * Read once, in the background, whether `userId` is a person. The statement
 * being built keeps the subquery; a later one uses the literal. A failed read
 * learns nothing, so the subquery stays.
 */
function learnPerson(userId: string): void {
  if (!lookupPerson || learning.has(userId)) return;
  if (learning.size >= KNOWN_PERSONS_MAX) learning.clear();
  learning.add(userId);
  lookupPerson(userId)
    .then((isPerson) => {
      if (!isPerson) return;
      if (knownPersons.size >= KNOWN_PERSONS_MAX) knownPersons.clear();
      knownPersons.add(userId);
    })
    .catch(() => {
      learning.delete(userId);
    });
}

/**
 * Whose space and project memberships `userId` acts through, as a subquery for
 * `inArray(<member user id column>, …)`: an agent is never a member, it acts
 * FOR the persons its live keys are linked to and, with no live linked key
 * (the Capture agent, a persona, a pod-wide key), for the person who installed
 * it (`created_by_user_id`); none when nobody owns it. Anyone else holds their
 * own. A request made with a key linked to a person already arrives as that
 * person. The role it gets there is capped (`agentRoleCap`, permissions.ts).
 *
 * Plain table names, never column objects: a relational query re-aliases the
 * columns of a raw fragment to its own table. `userId` may be an outer query's
 * column (a correlated audience read): the inner tables are aliased, so it
 * names the outer row.
 */
export function membershipHolderIds(userId: string | AnyColumn) {
  if (typeof userId === "string") {
    if (knownPersons.has(userId)) return sql`(${userId})`;
    learnPerson(userId);
  }
  return sql`(SELECT COALESCE(k.linked_user_id, u.created_by_user_id) FROM users u LEFT JOIN api_keys k ON k.user_id = u.id AND k.linked_user_id IS NOT NULL AND k.is_active AND k.revoked_at IS NULL WHERE u.id = ${userId} AND u.user_type = 'agent' UNION ALL SELECT ${userId} WHERE NOT EXISTS (SELECT 1 FROM users a WHERE a.id = ${userId} AND a.user_type = 'agent'))`;
}

/**
 * `userId` is an agent that acts for nobody: it has no live key, or no person
 * (none linked to its keys, none who installed it). An agent with a live key
 * acts for its {@link membershipHolderIds}; same aliases, for the same reasons.
 */
export function actsForNobody(userId: string | AnyColumn): SQL {
  if (typeof userId === "string" && knownPersons.has(userId)) return sql`false`;
  return sql`EXISTS (SELECT 1 FROM users u WHERE u.id = ${userId} AND u.user_type = 'agent' AND NOT EXISTS (SELECT 1 FROM api_keys k WHERE k.user_id = u.id AND k.is_active AND k.revoked_at IS NULL AND COALESCE(k.linked_user_id, u.created_by_user_id) IS NOT NULL))`;
}

export interface OwnerAndActor {
  ownerId: string;
  agentUserId: string | null;
}

/** The pod's owner: the oldest live `owner` pod member who is a person. */
export async function podOwner(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- any drizzle handle (db / tx)
  database: any
): Promise<string | null> {
  const [row] = (await database
    .select({ id: podMembers.userId })
    .from(podMembers)
    .innerJoin(users, eq(users.id, podMembers.userId))
    .where(
      and(
        eq(podMembers.podRole, "owner"),
        isNull(podMembers.removedAt),
        ne(users.userType, "agent")
      )
    )
    .orderBy(asc(podMembers.createdAt))
    .limit(1)) as Array<{ id: string }>;
  return row?.id ?? null;
}

/**
 * The owner and actor of a row `principalId` writes: a person owns it, the
 * agent is only the actor. Every agent-reachable insert stamps this, so a
 * caller handing in an agent id cannot make the agent the owner. An agent
 * nobody is recorded as installing is owned by the pod owner (the rule of
 * migration 0445); `ownerId` stays `principalId` only for a system id, or on a
 * pod with no live human owner. A failed read throws.
 */
export async function ownerAndActor(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- any drizzle handle (db / tx)
  database: any,
  principalId: string,
  agentUserId?: string | null
): Promise<OwnerAndActor> {
  const person = await personOfOwner(database, principalId);
  const isAgent = person !== undefined && person !== principalId;
  const owner = person === null ? await podOwner(database) : (person ?? null);
  return {
    ownerId: owner ?? principalId,
    agentUserId: agentUserId || (isAgent ? principalId : null),
  };
}

/**
 * The owner and actor of a row an approval creates: the person the proposal
 * was filed for, never the approver; the agent that wrote it is the actor.
 */
export function ownerOfProposal(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- any drizzle handle (db / tx)
  database: any,
  proposal: { subjectUserId?: string | null; agentUserId?: string | null },
  approverId: string
): Promise<OwnerAndActor> {
  return ownerAndActor(
    database,
    proposal.subjectUserId ?? proposal.agentUserId ?? approverId,
    proposal.agentUserId
  );
}

/**
 * {@link personOfOwner} for many owner ids in ONE read. An id with no users row
 * is absent from the map (a system owner: `undefined`, as above).
 */
export async function personsOfOwners(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- any drizzle handle (db / tx)
  database: any,
  ownerIds: readonly string[]
): Promise<Map<string, string | null>> {
  const out = new Map<string, string | null>();
  const ids = Array.from(new Set(ownerIds));
  if (ids.length === 0) return out;
  const rows = (await database
    .select({
      id: users.id,
      userType: users.userType,
      createdByUserId: users.createdByUserId,
    })
    .from(users)
    .where(inArray(users.id, ids))) as OwnerRow[];
  for (const row of rows) out.set(row.id, personOfRow(row));
  return out;
}

/**
 * Every user id that acts AS the same person as `actorId`: that person and each
 * agent they own (decision 782c862e: "agent-created automations fire on your
 * events too"). An agent acting for person P counts as P, so an event recorded
 * by any of these ids is P's event, and a row any of them owns is P's row.
 *
 * When `actorId` stands for no person (a system id, or an agent nobody owns),
 * the answer is `[actorId]` alone: nothing to widen to. Two reads at most,
 * never one per automation. A FAILED read throws.
 */
export async function actorsOfSamePerson(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- any drizzle handle (db / tx)
  database: any,
  actorId: string
): Promise<string[]> {
  const person = await personOfOwner(database, actorId);
  if (!person) return [actorId];
  const agents = (await database
    .select({ id: users.id })
    .from(users)
    .where(
      and(eq(users.userType, "agent"), eq(users.createdByUserId, person))
    )) as Array<{ id: string }>;
  return Array.from(new Set([person, actorId, ...agents.map((a) => a.id)]));
}

/**
 * The agents that act FOR `personId`: every `userType = 'agent'` user holding
 * an api key whose `linkedUserId` is that person (a surface agent's
 * `hub_inbound` key, an app's or a computer's `user_pat`; revoked keys count,
 * so a re-minted key for the same agent cannot revive what was taken away).
 * An agent with no key linked to a person (the Capture agent, an Intelligence
 * Service persona, a `podWide` key) acts for nobody and is never in this set.
 * One read. A FAILED read throws.
 */
export async function agentsActingFor(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- any drizzle handle (db / tx)
  database: any,
  personId: string
): Promise<string[]> {
  const rows = (await database
    .selectDistinct({ id: users.id })
    .from(apiKeys)
    .innerJoin(users, eq(users.id, apiKeys.userId))
    .where(
      and(eq(users.userType, "agent"), eq(apiKeys.linkedUserId, personId))
    )) as Array<{ id: string }>;
  return rows.map((r) => r.id);
}
