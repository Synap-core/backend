/**
 * The relation a SYSTEM kind's property creates (`relation: <relation_def slug>`,
 * the same declaration a template property carries), applied on every boot by
 * `applySystemPropertyRelations` through `resolvePropertyRelationDefs`.
 *
 * The relation must be POD-WIDE (a system kind is pod-wide; a space-local
 * relation is not looked up here). The property def must already exist on the
 * kind, owned by it: a pod that lacks it reports `property-def-not-found`, a
 * def that already holds another relation keeps it (`relation-already-set`).
 * One property per relation per kind. Rows that already hold a value are linked
 * only on request, through `relations.backfill`.
 */
export const SYSTEM_PROPERTY_RELATIONS: ReadonlyArray<{
  profileSlug: string;
  propertySlug: string;
  relation: string;
}> = [
  // The person who owns the deal: `assigned_to` ("Person assigned to ...").
  { profileSlug: "deal", propertySlug: "owner", relation: "assigned_to" },
  // The contact on the deal: `deal_for` ("Sales deal associated with a contact").
  { profileSlug: "deal", propertySlug: "deal-contact", relation: "deal_for" },
  // `deal-company` is undeclared: no pod-wide deal-to-company relation exists
  // (`deal_for` is the contact's; `works_at` / `affiliated_with` are person-to-
  // organization). A relation type is a founder decision, not invented here.
];
