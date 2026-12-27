/**
 * Compile-time contract: the relation row `@synap-core/types/relations`
 * declares is the row inferred from this package's table
 * (`schema/relations.ts`), WITHOUT the history columns of migration 0565.
 * No runtime code.
 *
 * The history columns (`state`, the release facts, the successor) are withheld
 * from the wire on purpose, for now: no reader or client uses them yet (W1 of
 * the link-state design), and a required field on the wire `Relation` would
 * break every client that builds one by hand (the synap-app mock graph).
 * They join the wire in the wave that first returns them, together with the
 * clients that read them; this carve-out and `_relationWithheld` go then.
 */
import type * as Wire from "@synap-core/types/relations";
import type { Relation, NewRelation } from "../schema/relations.js";
import type { Equal } from "./equal.js";

/** The columns of 0565 the wire does not carry yet. */
type RelationHistoryWithheld =
  | "state"
  | "updatedAt"
  | "releasedAt"
  | "releasedBy"
  | "releaseReason"
  | "replacedByLinkId";

export const _relation: Equal<
  Pick<Relation, keyof Wire.Relation & keyof Relation>,
  Wire.Relation
> = true;
export const _newRelation: Equal<
  Pick<NewRelation, keyof Wire.NewRelation & keyof NewRelation>,
  Wire.NewRelation
> = true;
export const _relationWithheld: Equal<
  Exclude<keyof Relation, keyof Wire.Relation>,
  RelationHistoryWithheld
> = true;
export const _newRelationWithheld: Equal<
  Exclude<keyof NewRelation, keyof Wire.NewRelation>,
  RelationHistoryWithheld
> = true;
