/**
 * What a web page's reads are called to the person about to send it: every read
 * a page may declare has a word, so none is ever "other data".
 */
import { describe, expect, it } from "vitest";
import { CELL_BRIDGE_READ_OPS } from "@synap-core/types/cell-bridge";
import { READ_WORDS, readWord } from "./page-sending-model";

const read = (op: string, over: Record<string, unknown> = {}) =>
  readWord({
    op,
    kind: null,
    kindName: null,
    role: null,
    limit: null,
    goesOut: false,
    ...over,
  });

describe("the words of a page's reads", () => {
  it("every read of the frame's list has one", () => {
    const unnamed = Object.keys(CELL_BRIDGE_READ_OPS).filter(
      (op) => read(op).word === "op"
    );
    expect(unnamed).toEqual([]);
  });

  it("one that is in no list is said by its name", () => {
    expect(read("later.thing")).toEqual({ word: "op", op: "later.thing" });
  });

  it("no name is in two lists", () => {
    const names = Object.values(READ_WORDS).flat() as string[];
    expect(names.filter((n, i) => names.indexOf(n) !== i)).toEqual([]);
  });

  it("a list says its kind by its name, else its key, and what narrows it", () => {
    expect(read("entities.list", { kind: "deal" })).toEqual({
      word: "records",
      kind: "deal",
    });
    expect(
      read("entities.list", {
        kind: "deal",
        kindName: "Deal",
        role: "client",
        limit: "20",
      })
    ).toEqual({ word: "records", kind: "Deal", role: "client", limit: "20" });
    expect(read("entities.list")).toEqual({ word: "everyRecord" });
    expect(read("entities.count").word).toBe("counts");
  });
});
