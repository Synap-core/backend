/**
 * A process that never registered who reads a thing says so: neither question
 * is answered "nobody".
 */
import { describe, expect, it } from "vitest";
import { entities } from "../schema/entities.js";
import {
  everybodyReadsClause,
  hasObjectRoomFloor,
  readableObjectIds,
} from "./channel-visibility.js";

const MISSING = /No read floor is registered for entity in this process/;
const id = "11111111-1111-4111-8111-111111111111";

describe("no read floor is registered in this process", () => {
  it("what one person reads, and what everybody reads, both throw", async () => {
    expect(hasObjectRoomFloor("entity")).toBe(false);
    await expect(
      readableObjectIds({} as never, "entity", "ada", [id])
    ).rejects.toThrow(MISSING);
    await expect(
      everybodyReadsClause({} as never, "entity", entities.id, ["ada"])
    ).rejects.toThrow(MISSING);
  });

  it("nothing asked is nothing read", async () => {
    expect(await readableObjectIds({} as never, "entity", "ada", [])).toEqual(
      new Set()
    );
  });
});
