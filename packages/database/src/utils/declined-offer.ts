/**
 * A DECLINED OFFER STAYS DECLINED until its thing changes.
 *
 * A rule that asks before it starts a playbook files one `playbook/run` card
 * per thing. When a person says no, the reject doors stamp what the thing
 * looked like at that moment on the card (`data.declinedState`, no column): a
 * hash of its title, kind, status and fields, and of every role it wears (a
 * lead's stage and score live on the role). The filing check
 * (`proposeRulePlaybookRun`, jobs) compares it with the thing as it is now.
 *
 * A hash, not `updated_at`: a re-read or a re-index moves the clock and
 * changes nothing. The clock answers only for a card declined before the stamp
 * existed.
 */
import { sql, type SQL } from "drizzle-orm";
import { entities } from "../schema/entities.js";
import { entityFacets } from "../schema/entity-facets.js";
import { proposals, ProposalStatus } from "../schema/proposals.js";
import { uuidFromTextSql } from "./uuid-from-text.js";

export const DECLINED_STATE_KEY = "declinedState" as const;

/** Values a write sets on a thing, or on the role (`facetId`) it wears. */
export interface ThingWrite {
  title?: string;
  status?: string;
  properties?: Record<string, unknown>;
  facetId?: string | null;
}

/**
 * What a thing looks like now, as one text; NULL when it is gone. With `write`:
 * what it will look like once exactly that is written.
 */
export function thingStateSql(subjectId: SQL, write: ThingWrite = {}): SQL {
  const patch = sql`${JSON.stringify(write.properties ?? {})}::jsonb`;
  const status = sql`${write.status ?? null}::text`;
  const patched = (row: "e" | "f") =>
    sql`COALESCE(${status}, ${sql.raw(row)}.status), COALESCE(${sql.raw(row)}.properties, '{}'::jsonb) || ${patch}`;
  const kind = write.facetId
    ? sql`e.status, COALESCE(e.properties, '{}'::jsonb)`
    : sql`e.status`;
  const role = (values: SQL) =>
    sql`jsonb_build_array(f.profile_id, f.context_entity_id, f.workspace_id, ${values})`;
  const plain = role(sql`f.status, COALESCE(f.properties, '{}'::jsonb)`);
  const roles = write.facetId
    ? sql`CASE WHEN f.id::text = ${write.facetId}::text THEN ${role(patched("f"))} ELSE ${plain} END`
    : plain;
  return sql`(SELECT md5(jsonb_build_array(COALESCE(${write.title ?? null}::text, e.title), e.type, ${kind}, (
      SELECT jsonb_agg(${roles} ORDER BY f.id)
        FROM ${entityFacets} f
       WHERE f.entity_id = e.id AND f.deleted_at IS NULL
    ))::text) FROM ${entities} e WHERE e.id = ${uuidFromTextSql(subjectId)})`;
}

const cardSubjectSql = sql`${proposals.data} -> 'data' ->> 'subjectId'`;

/**
 * The reject doors' extra `set`: the thing's state at the no. Nothing for any
 * proposal but a rule's card about ONE thing (a batch card names many).
 */
export function declinedStateSet(proposal: {
  targetType: string;
  proposalType: string;
  data: unknown;
}): { data?: SQL } {
  const data = proposal.data as {
    automationId?: unknown;
    data?: { subjectId?: unknown; subjectIds?: unknown };
  } | null;
  if (
    proposal.targetType !== "playbook" ||
    proposal.proposalType !== "run" ||
    !data?.automationId ||
    !data.data?.subjectId ||
    data.data.subjectIds
  ) {
    return {};
  }
  return { data: declinedDataSql() };
}

/** The card's data with its thing stamped as it is now. */
export function declinedDataSql(): SQL {
  return sql`${proposals.data} || jsonb_build_object(${DECLINED_STATE_KEY}::text, ${thingStateSql(cardSubjectSql)})`;
}

/**
 * This card is a person's no, and its thing has not changed since. Only
 * `rejected` with a reviewer is a no: a withdrawn, replaced or expired card was
 * never decided, and an agent's rejection names no reviewer.
 */
export function standsDeclinedSql(): SQL<boolean> {
  return sql<boolean>`COALESCE(${proposals.status} = ${ProposalStatus.REJECTED} AND ${proposals.reviewedBy} IS NOT NULL AND CASE
    WHEN ${proposals.data} ->> ${DECLINED_STATE_KEY}::text IS NOT NULL
      THEN ${proposals.data} ->> ${DECLINED_STATE_KEY}::text = ${thingStateSql(cardSubjectSql)}
    ELSE (SELECT GREATEST(e.updated_at, (SELECT max(f.updated_at) FROM ${entityFacets} f WHERE f.entity_id = e.id)) <= ${proposals.reviewedAt}
            FROM ${entities} e WHERE e.id = ${uuidFromTextSql(cardSubjectSql)})
  END, false)`;
}
