/**
 * The part of `proposals.data` a proposal's NAME is read from, as SQL: what a
 * list read selects instead of the whole payload (rule read-performance,
 * `proposal-data-whole`). Built from `PROPOSAL_NAME_DATA_KEYS`, the list
 * `extractProposalName` itself reads (`fingerprint.ts`, which stays DB-free),
 * so the projection and the reader cannot drift apart. Feed the result to
 * `extractProposalName`: it reads the same name as from the whole `data`.
 *
 * Shape: the envelope keys at the top; the payload keys nested under `data`
 * when `data.data` is an object, else at the top too (`extractPayload`).
 */

import { drizzleSql, proposals, type SQL } from "@synap/database";
import { PROPOSAL_NAME_DATA_KEYS } from "./fingerprint.js";

/** `'k1', <from>->'k1', 'k2', <from>->'k2', …` for `jsonb_build_object`. */
function pairs(keys: readonly string[], from: SQL): SQL {
  return drizzleSql.join(
    keys.map((k) => drizzleSql`${k}::text, ${from}->${k}::text`),
    drizzleSql`, `
  );
}

/** The name-bearing keys of `proposals.data`, as one jsonb value. */
export function proposalNameDataSql(): SQL<unknown> {
  const data = drizzleSql`${proposals.data}`;
  const nested = drizzleSql`${proposals.data}->'data'`;
  const { envelope, payload } = PROPOSAL_NAME_DATA_KEYS;
  return drizzleSql<unknown>`(jsonb_strip_nulls(jsonb_build_object(${pairs(envelope, data)})) || case when jsonb_typeof(${nested}) = 'object'
    then jsonb_build_object('data', jsonb_strip_nulls(jsonb_build_object(${pairs(payload, nested)})))
    else jsonb_strip_nulls(jsonb_build_object(${pairs(payload, data)}))
    end)`;
}
