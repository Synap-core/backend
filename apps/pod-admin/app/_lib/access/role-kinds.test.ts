import { describe, expect, it } from "vitest";
import { covers } from "@synap-core/types/grants";
import { cellPermission, kindCell, setKindCell } from "./role-kinds";

const KINDS = ["job", "client", "invoice"];

describe("a role's rights by kind", () => {
  it("reads a cell through the grant algebra, wildcards included", () => {
    expect(kindCell(["entity.*.read"], "job", "read")).toBe("on");
    expect(kindCell(["entity.*.read"], "job", "update")).toBe("off");
    expect(kindCell(["entity.job"], "job", "delete")).toBe("on");
    expect(kindCell(["entity.job"], "client", "read")).toBe("off");
  });

  it("turns a cell on by adding its own line, once", () => {
    const next = setKindCell(["entity.*.read"], KINDS, "job", "update", true);
    expect(next).toEqual(["entity.*.read", "entity.job.update"]);
    expect(setKindCell(next, KINDS, "job", "update", true)).toEqual(next);
  });

  it("turns off a cell a wider line covers by narrowing that line", () => {
    const next = setKindCell(["entity.*.read"], KINDS, "job", "read", false);
    expect([...next].sort()).toEqual([
      "entity.client.read",
      "entity.invoice.read",
    ]);
    // The result is exact: the cell is off, every other cell is unchanged.
    expect(next.some((p) => covers(p, cellPermission("job", "read")))).toBe(
      false
    );
    expect(kindCell(next, "client", "read")).toBe("on");
  });

  it("narrows a whole-kind line to the other three actions", () => {
    const next = setKindCell(["entity.job"], KINDS, "job", "delete", false);
    expect([...next].sort()).toEqual([
      "entity.job.create",
      "entity.job.read",
      "entity.job.update",
    ]);
  });

  it("locks a cell a line of another shape holds, and keeps that line", () => {
    expect(kindCell(["*"], "job", "read")).toBe("locked");
    expect(setKindCell(["*"], KINDS, "job", "read", false)).toEqual(["*"]);
  });
});
