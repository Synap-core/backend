/**
 * The record gate with every record readable, for a suite whose database is a
 * hand-written double and whose subject is something else:
 *
 *   vi.mock("<…>/services/proposals/record-gate.js", (importOriginal) =>
 *     import("<…>/__tests__/open-record-gate.js").then((m) => m.openRecordGate(importOriginal))
 *   );
 *
 * The gate itself runs on a real Postgres in
 * `routers/proposals/__tests__/record-request-gate.pglite.test.ts`, its cost
 * per page included. A PGlite suite never needs this: it adds the tables the
 * gate reads (`pgliteRecordRuleDdl`).
 */
type Gate = typeof import("../services/proposals/record-gate.js");

export async function openRecordGate(
  importOriginal: () => Promise<unknown>
): Promise<Gate> {
  const actual = (await importOriginal()) as Gate;
  return {
    ...actual,
    recordGate: async () => ({
      withheld: new Set(),
      undecidable: new Set(),
      notShown: new Set(),
      partly: new Map(),
    }),
    recordOwnerDecides: async () => new Set<string>(),
    decidesAsRecordOwner: async () => false,
    leaveUnreadableRequestsUnnamed: (async (rows: unknown) =>
      rows) as unknown as Gate["leaveUnreadableRequestsUnnamed"],
  };
}
