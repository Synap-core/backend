/**
 * Every pack `readItemPackRefs` recognises says which records its items
 * change (`packRecordIds`): a pack kind added to the one and not the other
 * would be read by nobody's records.
 *
 * What it reads is the source of the two functions: the `is…PackData(` calls
 * and the `top?.<key>` shapes each tests. A pack recognised some other way (a
 * helper of its own) is not seen by the first case; the second pins the packs
 * there are.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { packRecordIds, readItemPackRefs } from "./item-pack.js";

const source = readFileSync(
  fileURLToPath(new URL("./item-pack.ts", import.meta.url)),
  "utf8"
);
const bodyOf = (name: string): string => {
  const start = source.indexOf(`export function ${name}(`);
  expect(start, name).toBeGreaterThan(-1);
  return source.slice(start, source.indexOf("\n}\n", start));
};
const recognisers = (body: string): Set<string> =>
  new Set([
    ...[...body.matchAll(/\b(is\w+PackData)\(/g)].map((m) => m[1]!),
    ...[...body.matchAll(/top\?\.(\w+)/g)].map((m) => `top.${m[1]}`),
  ]);

describe("a pack says which records its items change", () => {
  it("packRecordIds recognises every pack readItemPackRefs does", () => {
    const refs = recognisers(bodyOf("readItemPackRefs"));
    expect(refs.size).toBeGreaterThan(0);
    const records = recognisers(bodyOf("packRecordIds"));
    expect([...refs].filter((r) => !records.has(r))).toEqual([]);
  });

  it("each pack it reads names its records; what is no pack is null", () => {
    const id = "6f1c1c1e-0000-4000-8000-000000000001";
    const packs: unknown[] = [
      {
        data: {
          schema: 1,
          batchId: "b",
          items: [{ ref: id, id, subject: {}, patch: {}, before: {} }],
        },
      },
      { data: { schema: "delete_pack/1", batchId: "b", items: [{ ref: id }] } },
      {
        items: [
          { ref: `merge_entities:${id}`, subject: { kind: "entity", id } },
        ],
      },
      {
        deferredWrites: [
          { ref: "w", subjectType: "entity", action: "update", data: { id } },
        ],
      },
    ];
    for (const pack of packs) {
      expect(readItemPackRefs(pack).length, JSON.stringify(pack)).toBe(1);
      expect(packRecordIds(pack), JSON.stringify(pack)).toEqual([id]);
    }
    expect(packRecordIds({ data: { title: "One record" } })).toBeNull();
  });
});
