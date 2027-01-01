/**
 * What a request is, is its row's target and type together
 * (`services/proposals/request-door.ts`): the executors, the review rungs and
 * the filing door read nothing else.
 *
 *  - no executor keyed on its target is reached by its type alone;
 *  - every executor found by its type alone says which targets it is filed on;
 *  - none of the files that judge or run a request reads the kind a payload
 *    names. The scan sees `payload.targetType`, `data.changeType` and a
 *    destructuring of either from one of these names.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { registerApproveExecutors } from "../routers/proposals/approve-executors.js";
import { proposalExecRegistry } from "../routers/proposals/execution-registry.js";
import {
  TARGETS_OF_TYPE,
  doorOfRequest,
  saysAnotherAct,
  typeFitsTarget,
} from "../services/proposals/request-door.js";

registerApproveExecutors();
const keys = proposalExecRegistry
  .getAll()
  .map((e) => e.key as string)
  .filter((key) => !key.includes("*"));

describe("the executor of a request", () => {
  it("is never found by a type that holds a target", () => {
    const paired = keys.filter((key) => key.includes("/"));
    expect(paired.length).toBeGreaterThan(100);
    for (const key of paired) {
      const own = proposalExecRegistry.resolveExact(key);
      expect(proposalExecRegistry.resolve(key, key.split("/")[1])).toBe(own);
      expect(proposalExecRegistry.resolve(`made_up/${key}`, key), key).not.toBe(
        own
      );
      expect(typeFitsTarget({ targetType: "made_up", proposalType: key })).toBe(
        false
      );
    }
  });

  it("found by its type alone, says which targets it is for", () => {
    expect(keys.filter((key) => !key.includes("/")).sort()).toEqual(
      Object.keys(TARGETS_OF_TYPE).sort()
    );
  });
});

describe("a payload that names an act", () => {
  const row = { targetType: "view", proposalType: "update", targetId: "v-1" };
  it.each([
    [{}, false],
    [{ targetType: "view", changeType: "update" }, false],
    [{ changeType: "delete" }, true],
    [{ targetType: "entity" }, true],
    [{ targetType: "entity", changeType: "update" }, true],
    [{ targetType: null }, true],
    [{ data: { id: "v-1" } }, false],
    [{ data: { id: "v-2" } }, true],
    [{ data: { name: "New" } }, false],
  ])("%j says another than its row: %s", (payload, another) => {
    expect(saysAnotherAct(row, payload)).toBe(another);
  });

  it("the key is the row's two words", () => {
    expect(doorOfRequest(row)).toBe("view/update");
  });
});

const SRC = join(import.meta.dirname, "..");
const JUDGES = [
  "routers/proposals/review-authority.ts",
  "routers/proposals/execution-registry.ts",
  "routers/proposals/apply-approval.ts",
  "routers/hub-protocol/rest/proposals.ts",
  "services/proposals/who-may-approve.ts",
  "services/proposals/pod-wide-change.ts",
  "services/proposals/proposal-class.ts",
  "services/proposals/record-gate.ts",
  "services/proposals/deletion-target.ts",
  "services/proposals/ordinary-approval.ts",
  "services/capabilities/install-scope.ts",
  "services/cells/cell-live-rule.ts",
  "utils/proposal-visibility.ts",
];
const executors = readdirSync(join(SRC, "routers/proposals/executors"))
  .filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts"))
  .map((f) => `routers/proposals/executors/${f}`);

const FROM = "(?:data|payload|envelope|stored|outer|inner|request\\w*)";
const READS = new RegExp(
  `\\b${FROM}\\??\\.(?:targetType|changeType)\\b` +
    `|\\{[^{}]*\\b(?:targetType|changeType)\\b[^{}]*\\}\\s*=\\s*${FROM}\\b`,
  "g"
);
const code = (text: string) =>
  text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

describe("the files that judge or run a request", () => {
  it("the scan sees a read of the payload's kind", () => {
    for (const sample of [
      "if (payload.targetType === 'entity')",
      "data?.changeType",
      "const { targetType, changeType, data: d } = payload as X;",
    ])
      expect(code(sample).match(READS), sample).not.toBeNull();
    expect("proposal.targetType".match(READS)).toBeNull();
  });

  it("read the kind from the row", () => {
    expect(executors.length).toBeGreaterThan(25);
    const found = [...JUDGES, ...executors].flatMap((file) =>
      (code(readFileSync(join(SRC, file), "utf8")).match(READS) ?? []).map(
        (read) => `${file}: ${read}`
      )
    );
    // The filing door alone, before it stores anything: does the payload name
    // a target, and is it a whole envelope?
    const door = "routers/hub-protocol/rest/proposals.ts";
    expect(found).toEqual([
      `${door}: data.targetType`,
      `${door}: data.targetType`,
      `${door}: data.changeType`,
    ]);
  });
});
