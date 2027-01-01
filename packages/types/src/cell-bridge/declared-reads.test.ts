/**
 * Declared reads: a subset of the ceiling, checked by the pod's frame read
 * door. Each row rules out a wrong answer: a read the declaration does not
 * name passing, a pinned param read with another value passing, a malformed
 * stored declaration reading as "undeclared" (everything allowed).
 */
import { describe, expect, it } from "vitest";
import {
  CELL_BRIDGE_DECLARED_MAX,
  CELL_BRIDGE_READ_OPS,
  RENDERER_BUNDLE_DECLARED_READS_MAX,
  cellBridgeOpsNamedIn,
  isReadDeclared,
  parseDeclaredReads,
  parseDeclaredWrites,
  readsNamedInSource,
  storedDeclaredReads,
  withReadsNamedInSource,
} from "./index.js";

describe("parseDeclaredReads: a subset of the ceiling", () => {
  it("takes ops of the table, with params of the op's own list", () => {
    expect(
      parseDeclaredReads([
        { op: "entities.list", params: { profileSlug: "deal" } },
        { op: "documents.get", params: { documentId: "*" } },
        { op: "lifecycle.home" },
      ])
    ).toEqual({
      ok: true,
      value: [
        { op: "entities.list", params: { profileSlug: "deal" } },
        { op: "documents.get", params: { documentId: "*" } },
        { op: "lifecycle.home" },
      ],
    });
  });

  it("refuses an op outside the ceiling", () => {
    const r = parseDeclaredReads([{ op: "users.list" }]);
    expect(r.ok).toBe(false);
    expect(!r.ok && r.error).toContain("is not a frame read");
  });

  it("refuses a param the op does not take (the lens is never one)", () => {
    const r = parseDeclaredReads([
      { op: "entities.list", params: { workspaceId: "x" } },
    ]);
    expect(r.ok).toBe(false);
    expect(!r.ok && r.error).toContain("is not a param of");
  });

  it("refuses a non-string or empty value, and a non-list", () => {
    expect(
      parseDeclaredReads([{ op: "entities.list", params: { limit: 5 } }]).ok
    ).toBe(false);
    expect(
      parseDeclaredReads([{ op: "entities.list", params: { profileSlug: "" } }])
        .ok
    ).toBe(false);
    expect(parseDeclaredReads({ op: "entities.list" }).ok).toBe(false);
  });

  it("refuses more than 50 entries", () => {
    expect(
      parseDeclaredReads(
        Array.from({ length: 51 }, () => ({ op: "lifecycle.home" }))
      ).ok
    ).toBe(false);
  });

  it("a renderer bundle's declaration is held to the read ceiling's size, derived from it (finding cc552a04)", () => {
    const ops = Object.keys(CELL_BRIDGE_READ_OPS);
    expect(RENDERER_BUNDLE_DECLARED_READS_MAX).toBe(ops.length);
    expect(ops.length).toBeGreaterThan(CELL_BRIDGE_DECLARED_MAX);
    const all = ops.map((op) => ({ op }));
    // Hand-written (the default cap): refused past 50.
    expect(parseDeclaredReads(all)).toEqual({
      ok: false,
      error: `\`reads\` holds at most ${CELL_BRIDGE_DECLARED_MAX} entries.`,
    });
    // A bundle's (the whole ceiling): taken; one more is refused.
    const bundle = { max: RENDERER_BUNDLE_DECLARED_READS_MAX };
    expect(parseDeclaredReads(all, bundle)).toEqual({ ok: true, value: all });
    expect(parseDeclaredReads([...all, { op: ops[0] }], bundle).ok).toBe(false);
  });
});

describe("parseDeclaredWrites", () => {
  it("takes ops of the write table only", () => {
    expect(parseDeclaredWrites([{ op: "create_entity" }])).toEqual({
      ok: true,
      value: [{ op: "create_entity" }],
    });
    expect(parseDeclaredWrites([{ op: "delete_everything" }]).ok).toBe(false);
  });

  it("capture_text and keep_link are declared by any module cell (governed by the view's trust, not person-gesture ops)", () => {
    expect(
      parseDeclaredWrites([{ op: "capture_text" }, { op: "keep_link" }])
    ).toEqual({
      ok: true,
      value: [{ op: "capture_text" }, { op: "keep_link" }],
    });
  });

  it("send_line (a line in the person's name, frame contract 72) is declared only by a renderer bundle from Synap, like act", () => {
    expect(parseDeclaredWrites([{ op: "send_line" }])).toEqual({
      ok: false,
      error:
        'writes[0].op "send_line" is declared only by a renderer bundle from Synap.',
    });
    expect(
      parseDeclaredWrites([{ op: "capture_text" }, { op: "send_line" }]).ok
    ).toBe(false);
    expect(
      parseDeclaredWrites([{ op: "send_line" }], { liveOps: true })
    ).toEqual({ ok: true, value: [{ op: "send_line" }] });
  });

  it("create_document and create_view are declared by any module cell (governed by the view's trust, not person-gesture ops)", () => {
    expect(
      parseDeclaredWrites([{ op: "create_document" }, { op: "create_view" }])
    ).toEqual({
      ok: true,
      value: [{ op: "create_document" }, { op: "create_view" }],
    });
  });

  it("act (a block's action, as the person) is declared only where the install allows it: a bundle from Synap", () => {
    // A cell, a page, a package's cell: refused, so no other frame ever acts.
    expect(parseDeclaredWrites([{ op: "act" }])).toEqual({
      ok: false,
      error:
        'writes[0].op "act" is declared only by a renderer bundle from Synap.',
    });
    expect(
      parseDeclaredWrites([{ op: "document.room" }, { op: "act" }], {
        liveOps: true,
      })
    ).toEqual({
      ok: true,
      value: [{ op: "document.room" }, { op: "act" }],
    });
  });
});

describe("storedDeclaredReads", () => {
  it("null or absent: undeclared", () => {
    expect(storedDeclaredReads(null)).toBeNull();
    expect(storedDeclaredReads(undefined)).toBeNull();
  });
  it("a stored value that does not parse declares nothing allowed, never undeclared", () => {
    expect(storedDeclaredReads([{ op: "users.list" }])).toEqual([]);
    expect(storedDeclaredReads("everything")).toEqual([]);
  });
  it("a renderer bundle's stored declaration over 50 is read whole, never as nothing allowed (cc552a04)", () => {
    const all = Object.keys(CELL_BRIDGE_READ_OPS).map((op) => ({ op }));
    expect(storedDeclaredReads(all)).toEqual(all);
  });
});

/**
 * What a cell write that states no reads stores (finding e8258461): the read
 * ops its source names, never NULL. Rules out "a name outside the ceiling
 * is stored", "a write op is declared as a read", "a pinned param is
 * widened by a source-only write" and "a stored declaration is dropped".
 */
describe("readsNamedInSource / withReadsNamedInSource", () => {
  const SOURCE = `synap.query("entities.list", {}); window.synap.query('entities.get', { id });
    query(\`graph.skeleton\`); synap.query("entities.list"); synap.query("users.list");
    synap.mutate("update_entity", {}); synap.query(opName, {});`;

  it("names the read and write ops a source calls, first appearance first", () => {
    expect(cellBridgeOpsNamedIn(SOURCE)).toEqual({
      reads: ["entities.list", "entities.get", "graph.skeleton", "users.list"],
      writes: ["update_entity"],
    });
  });

  it("declares the ceiling reads it names, once, sorted, no params; none named: []", () => {
    expect(readsNamedInSource(SOURCE)).toEqual([
      { op: "entities.get" },
      { op: "entities.list" },
      { op: "graph.skeleton" },
    ]);
    expect(readsNamedInSource("export default () => null")).toEqual([]);
  });

  it("a row that declares nothing gets the source's reads", () => {
    expect(withReadsNamedInSource(null, SOURCE)).toEqual(
      readsNamedInSource(SOURCE)
    );
  });

  it("a stored declaration is kept whole, pinned params included, plus the ops it lacks", () => {
    const stored = [
      { op: "entities.list", params: { profileSlug: "deal" } },
      { op: "documents.get" },
    ];
    expect(withReadsNamedInSource(stored, SOURCE)).toEqual([
      ...stored,
      { op: "entities.get" },
      { op: "graph.skeleton" },
    ]);
    expect(withReadsNamedInSource([], "export default () => null")).toEqual([]);
  });
});

describe("isReadDeclared", () => {
  const declared = [
    { op: "entities.list" as const, params: { profileSlug: "deal" } },
    { op: "views.execute" as const, params: { id: "*" } },
  ];

  it("the declared op with its pinned value: allowed, other params free", () => {
    expect(
      isReadDeclared(declared, "entities.list", {
        profileSlug: "deal",
        limit: 10,
      })
    ).toBe(true);
  });

  it("an op not declared: refused", () => {
    expect(isReadDeclared(declared, "documents.get", { documentId: "d" })).toBe(
      false
    );
  });

  it("the pinned param with another value, or missing: refused", () => {
    expect(
      isReadDeclared(declared, "entities.list", { profileSlug: "person" })
    ).toBe(false);
    expect(isReadDeclared(declared, "entities.list", {})).toBe(false);
  });

  it('"*": any value, or none', () => {
    expect(isReadDeclared(declared, "views.execute", { id: "v1" })).toBe(true);
    expect(isReadDeclared(declared, "views.execute", {})).toBe(true);
  });

  it("a pinned list param allows any of its keys, never another", () => {
    // Rules out "a list compares as one string" (a subset refused) and "a
    // list sneaks an undeclared key past its pin".
    const kinds = [
      { op: "flow.of" as const, params: { profileSlugs: "deal,task,lead" } },
    ];
    expect(
      isReadDeclared(kinds, "flow.of", { profileSlugs: "task,deal" })
    ).toBe(true);
    expect(
      isReadDeclared(kinds, "flow.of", { profileSlugs: "deal,invoice" })
    ).toBe(false);
    expect(isReadDeclared(kinds, "flow.of", { profileSlug: "deal" })).toBe(
      false
    );
  });

  it("an empty declaration refuses everything", () => {
    expect(isReadDeclared([], "lifecycle.home", {})).toBe(false);
  });

  it("values compare as strings", () => {
    expect(
      isReadDeclared(
        [{ op: "entities.list", params: { limit: "10" } }],
        "entities.list",
        { limit: 10 }
      )
    ).toBe(true);
  });
});
