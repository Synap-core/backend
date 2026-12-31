/**
 * Marks a `capabilityContainers.create` caller context as THE capability
 * definition applier (`create-from-definition.ts`), the one writer of
 * `metadata.deliveryFacts` (the event map of a delivery source). A Symbol: no
 * HTTP body or JSON can carry it.
 *
 * Its own module, not the router's: the applier's tests mock
 * `routers/capability-containers.js`, and a symbol read through that mock
 * would be undefined.
 */
export const CAPABILITY_DEFINITION_APPLIER: unique symbol = Symbol(
  "capabilityContainers.definitionApplier"
);
