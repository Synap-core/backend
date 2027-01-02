/**
 * A board's stored body, in each form one was ever stored, is handed out
 * without its cards' copies of their records, and with everything else. A
 * saved version is built as `handleWhiteboardSnapshot` (jobs
 * `snapshot-worker.ts`) stores it: the realtime server's state reply, whole,
 * in base64.
 */
import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { servedBoardBody } from "./served-board-body.js";

const DOC = "2c2c2c2c-0000-4000-8000-0000000000bb";
const SECRET = "salary-91000";
const note = {
  id: "shape:note",
  type: "sticky",
  props: { content: "Call Ana" },
};
const records = (properties: object) => ({
  "shape:card": {
    id: "shape:card",
    type: "entityCard",
    props: { entityId: "e-1", title: "Ana", properties },
  },
  "shape:note": note,
});
const HELD = records({ note: SECRET });
const CLEAN = records({});

function state(held: object): string {
  const doc = new Y.Doc();
  const map = doc.getMap(`tl_map_${DOC}`);
  for (const [id, record] of Object.entries(held)) map.set(id, record);
  return Buffer.from(Y.encodeStateAsUpdate(doc)).toString("base64");
}
function read(base64: string) {
  const bytes = Buffer.from(base64, "base64");
  const doc = new Y.Doc();
  Y.applyUpdate(doc, new Uint8Array(bytes));
  return {
    records: doc.getMap(`tl_map_${DOC}`).toJSON(),
    raw: bytes.toString("latin1"),
  };
}

describe("servedBoardBody", () => {
  // Reverting line: `if (json !== null) return json` (to the body).
  it("the JSON body", () => {
    expect(
      JSON.parse(servedBoardBody(JSON.stringify({ store: HELD }), DOC)!)
    ).toEqual({ store: CLEAN });
  });

  // Reverting line: `if (clean !== record) records.set(id, clean)`.
  it("the old editor state: gone from its history too", () => {
    const out = servedBoardBody(`yjs:${state(HELD)}`, DOC)!;
    const { records: held, raw } = read(out.slice("yjs:".length));
    expect(held).toEqual(CLEAN);
    expect(raw).toContain("Call Ana");
    expect(raw).not.toContain(SECRET);
  });

  // Reverting line: `const state = cleanState(reply.state, documentId)`.
  it("a saved version: the same reply, its state clean", () => {
    const reply = { roomId: "r", state: state(HELD), byteLength: 3 };
    const body = Buffer.from(JSON.stringify(reply)).toString("base64");
    const out = JSON.parse(
      Buffer.from(servedBoardBody(body, DOC)!, "base64").toString("utf-8")
    );
    expect(out).toMatchObject({ roomId: "r", byteLength: 3 });
    const { records: held, raw } = read(out.state);
    expect(held).toEqual(CLEAN);
    expect(raw).not.toContain(SECRET);
  });

  // Reverting line: any `null` returned for what cannot be read.
  it("what it cannot read is not handed out; an empty body is empty", () => {
    const text = JSON.stringify({ store: HELD });
    for (const body of [text.slice(0, -9), "yjs:!!!!", "c3RhdGU="])
      expect(servedBoardBody(body, DOC)).toBeNull();
    expect(servedBoardBody("", DOC)).toBe("");
  });
});
