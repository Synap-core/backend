/**
 * A request about a thing that belongs to nobody and to no space changes the
 * whole pod: a pod admin approves it (`services/proposals/pod-wide-change.ts`).
 *
 * The set is derived: every registered executor whose target's table has no
 * space and no person column. Each is in `POD_WIDE_KINDS`, or here with what
 * decides it instead. A new one is red until it is placed.
 */
import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import { describe, expect, it } from "vitest";
import * as schema from "@synap/database/schema";
import { registerApproveExecutors } from "../routers/proposals/approve-executors.js";
import { proposalExecRegistry } from "../routers/proposals/execution-registry.js";
import { governanceApprovalFloorFor } from "../services/guidelines/guideline-versions.js";
import { POD_WIDE_KINDS } from "../services/proposals/pod-wide-change.js";

const DECIDED_OTHERWISE: Record<string, string> = {
  "agentDuty/create":
    "a member adds a duty directly (`agentUsers.addDuty`); one their agent " +
    "asks for is theirs to approve",
  "trusted_issuer/trusted_issuer.widen_scopes":
    "a pod admin, by the floor every approval passes (`governanceApprovalFloorFor`)",
};

const columnsOf = new Map(
  (Object.values(schema) as unknown[])
    .filter(
      (v): v is PgTable =>
        !!v &&
        typeof v === "object" &&
        Symbol.for("drizzle:IsDrizzleTable") in v
    )
    .map((t) => {
      const { name, columns } = getTableConfig(t);
      return [name, columns.map((c) => c.name)] as const;
    })
);
const tableOf = (targetType: string) => {
  const name = targetType.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);
  return name.endsWith("y") ? `${name.slice(0, -1)}ies` : `${name}s`;
};
/** Its table is there and keeps neither a space nor a person (who made it aside). */
const isOfTheWholePod = (key: string) => {
  const columns = columnsOf.get(tableOf(key.split("/")[0]!));
  return (
    !!columns &&
    !columns.some((c) =>
      /^(?!created_by).*(workspace_id|user_id|owner)/.test(c)
    )
  );
};

registerApproveExecutors();
const registered = () =>
  proposalExecRegistry.getAll().map((e) => e.key as string);

describe("a request about a thing of the whole pod", () => {
  it("is a pod admin's, or says what decides it", () => {
    const found = registered().filter(isOfTheWholePod);
    expect(found).toEqual(
      expect.arrayContaining([
        "aiProvider/update",
        "agentTemplate/update",
        ...Object.keys(DECIDED_OTHERWISE),
      ])
    );
    expect(
      found.filter(
        (k) => !POD_WIDE_KINDS.has(k) && !Object.hasOwn(DECIDED_OTHERWISE, k)
      )
    ).toEqual([]);
  });

  it("no entry outlives its executor", () => {
    const known = new Set(registered());
    expect(
      [...POD_WIDE_KINDS, ...Object.keys(DECIDED_OTHERWISE)].filter(
        (k) => !known.has(k)
      )
    ).toEqual([]);
  });

  it("the floor holds for an outside service's rights", () => {
    expect(governanceApprovalFloorFor("trusted_issuer.widen_scopes")).toBe(
      "pod-admin"
    );
  });
});
