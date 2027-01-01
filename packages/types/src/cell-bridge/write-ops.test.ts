/**
 * The typed writes a module frame may ask for (`write-ops.ts`): the table,
 * the payload check, and who may write at all.
 */
import { cellBridgeAnswerCap } from "./host.js";
import { describe, expect, it } from "vitest";
import {
  CELL_BRIDGE_ACT_OP,
  CELL_BRIDGE_MAX_WRITE_TEXT,
  CELL_BRIDGE_PERSON_WRITE_OPS,
  CELL_BRIDGE_MAX_PROPERTIES_CHARS,
  CELL_BRIDGE_MAX_STRUCTURE_CHARS,
  CELL_BRIDGE_WRITE_NEEDS_TYPE,
  CELL_BRIDGE_WRITE_OPS,
  CELL_BRIDGE_WRITE_OP_NAMES,
  CELL_BRIDGE_WRITE_REFUSED,
  CELL_BRIDGE_WRITE_WAIT_MS,
  CELL_BRIDGE_WRITE_WAIT_OVER,
  cellBridgeWriteRefusal,
  cellMayAct,
  cellMaySendPersonOp,
  commandArgumentValues,
  createRuleFrameScope,
  CREATE_RULE_NEEDS_SPACE,
  CREATE_VIEW_FRAME_TYPES,
  createViewFrameType,
  isCellBridgePersonWriteOp,
  isCellBridgeWriteOp,
  pickBridgeFields,
  pickBridgeWritePayload,
} from "./index.js";

const ID = "11111111-1111-4111-8111-111111111111";
const ID2 = "22222222-2222-4222-8222-222222222222";

describe("the write table", () => {
  it("is the four governed writes, the one block action, the two governed runs, the palette's three writes, a room's attachment and a deck's save, nothing more", () => {
    expect([...CELL_BRIDGE_WRITE_OP_NAMES].sort()).toEqual(
      [
        "act",
        "create_entity",
        "create_relation",
        "delete_entity",
        "update_entity",
        // Frame contract 24: what a command bar runs.
        "run_playbook",
        "run_capability",
        // Frame contract 39: the palette brain's writes.
        "start_session",
        "create_rule",
        "run_command",
        // Frame contract 50: a file attached in a room.
        "attach_file",
        // Frame contract 66: a deck edited by hand; 73: a page.
        "save_slides",
        "save_page",
        // Frame contract 69: what the command bar keeps.
        "capture_text",
        "keep_link",
        // Frame contract 72: what the command bar sends.
        "send_line",
        // Frame contract 76: what the command bar makes.
        "create_document",
        "create_view",
      ].sort()
    );
    // The person-gesture ops: the block action and, from frame contract 50,
    // a room's attachment, from 66 a deck's save, from 72 a line sent in the
    // person's name, and from 73 a page's save.
    expect([...CELL_BRIDGE_PERSON_WRITE_OPS]).toEqual([
      CELL_BRIDGE_ACT_OP,
      "attach_file",
      "save_slides",
      "send_line",
      "save_page",
    ]);
    for (const op of ["entities.create", "toString", "__proto__", "", 1, null])
      expect(isCellBridgeWriteOp(op)).toBe(false);
  });

  it("no op lets the frame choose its lens or its trust", () => {
    for (const fields of Object.values(CELL_BRIDGE_WRITE_OPS))
      for (const banned of [
        "workspaceId",
        "projectId",
        "viewContext",
        "source",
        "trusted",
      ])
        expect(Object.keys(fields)).not.toContain(banned);
  });
});

describe("pickBridgeWritePayload", () => {
  it("keeps the op's own fields and drops the lens, the trust and the rest", () => {
    expect(
      pickBridgeWritePayload("create_entity", {
        profileSlug: "task",
        title: "Call Ada",
        properties: { priority: "high", tags: ["a"], due: null },
        workspaceId: ID,
        projectId: ID2,
        viewContext: { typeKey: "forged" },
        source: "agent",
        trusted: true,
        extra: 1,
      })
    ).toEqual({
      ok: true,
      payload: {
        profileSlug: "task",
        title: "Call Ada",
        properties: { priority: "high", tags: ["a"], due: null },
      },
    });
  });

  it("an update needs an id and properties or a title; expectedStatus may be null", () => {
    expect(
      pickBridgeWritePayload("update_entity", {
        id: ID,
        properties: { status: "done" },
        expectedStatus: null,
      })
    ).toEqual({
      ok: true,
      payload: { id: ID, properties: { status: "done" }, expectedStatus: null },
    });
    for (const nothing of [
      { id: ID },
      { id: ID, expectedStatus: "todo" },
      { id: ID, title: undefined, properties: undefined },
    ])
      expect(pickBridgeWritePayload("update_entity", nothing)).toEqual({
        ok: false,
        error: '"update_entity" needs title or properties.',
      });
  });

  it("an update may rename: a title alone, or with properties", () => {
    expect(
      pickBridgeWritePayload("update_entity", { id: ID, title: "Call Ada" })
    ).toEqual({ ok: true, payload: { id: ID, title: "Call Ada" } });
    expect(
      pickBridgeWritePayload("update_entity", {
        id: ID,
        title: "Call Ada",
        properties: { priority: "high" },
      })
    ).toEqual({
      ok: true,
      payload: { id: ID, title: "Call Ada", properties: { priority: "high" } },
    });
    // A title is text of 1 to 500 characters: empty, too long or not text
    // refuses the whole write.
    for (const title of ["", "x".repeat(501), 7, null])
      expect(
        pickBridgeWritePayload("update_entity", {
          id: ID,
          title,
          properties: { priority: "high" },
        }).ok,
        String(title)
      ).toBe(false);
  });

  it("ids must be UUIDs; a relation type is a short slug", () => {
    expect(pickBridgeWritePayload("delete_entity", { id: "e1" })).toEqual({
      ok: false,
      error: "id must be an id.",
    });
    expect(
      pickBridgeWritePayload("create_relation", {
        sourceEntityId: ID,
        targetEntityId: ID2,
        type: "works_at",
      })
    ).toEqual({
      ok: true,
      payload: { sourceEntityId: ID, targetEntityId: ID2, type: "works_at" },
    });
    for (const type of ["", "a b", "x".repeat(65), "-x", 3])
      expect(
        pickBridgeWritePayload("create_relation", {
          sourceEntityId: ID,
          targetEntityId: ID2,
          type,
        }).ok,
        String(type)
      ).toBe(false);
  });

  it("refuses prototype keys at any depth", () => {
    const top = JSON.parse('{"__proto__": {"polluted": true}}') as unknown;
    const deep = JSON.parse(
      '{"a": {"b": [{"constructor": {"x": 1}}]}}'
    ) as unknown;
    for (const properties of [top, deep, { constructor: "x" }]) {
      const out = pickBridgeWritePayload("update_entity", {
        id: ID,
        properties,
      });
      expect(out.ok).toBe(false);
    }
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });

  it("refuses more than 50 keys and more than 32 KB", () => {
    const many = Object.fromEntries(
      Array.from({ length: 51 }, (_, i) => [`k${i}`, i])
    );
    expect(
      pickBridgeWritePayload("update_entity", { id: ID, properties: many })
    ).toEqual({
      ok: false,
      error: "properties has 51 keys; at most 50.",
    });
    const fifty = Object.fromEntries(
      Array.from({ length: 50 }, (_, i) => [`k${i}`, i])
    );
    expect(
      pickBridgeWritePayload("update_entity", { id: ID, properties: fifty }).ok
    ).toBe(true);
    const big = { notes: "x".repeat(CELL_BRIDGE_MAX_PROPERTIES_CHARS) };
    const out = pickBridgeWritePayload("update_entity", {
      id: ID,
      properties: big,
    });
    expect(out.ok).toBe(false);
    expect(!out.ok && out.error).toMatch(/too large/);
  });

  it("refuses values that are not JSON", () => {
    for (const value of [
      Number.NaN,
      Infinity,
      () => 1,
      new Date(0),
      new Map(),
      Symbol("s"),
    ]) {
      expect(
        pickBridgeWritePayload("update_entity", {
          id: ID,
          properties: { v: value },
        }).ok,
        String(value)
      ).toBe(false);
    }
    expect(
      pickBridgeWritePayload("update_entity", { id: ID, properties: [] }).ok
    ).toBe(false);
  });

  it("the checked payload is a copy: the frame's object is not what is sent", () => {
    const properties = { a: { b: 1 } };
    const out = pickBridgeWritePayload("update_entity", { id: ID, properties });
    expect(out.ok && out.payload.properties).toEqual(properties);
    expect(out.ok && out.payload.properties).not.toBe(properties);
  });

  it("a payload that is not an object is refused", () => {
    for (const payload of [null, "x", [], 1])
      expect(pickBridgeWritePayload("delete_entity", payload).ok).toBe(false);
  });

  it("act carries an action slug, its subject's id, an input object and the fingerprint the person was shown; nothing else", () => {
    expect(
      pickBridgeWritePayload("act", {
        action: "answer-ask",
        subjectId: ID,
        input: { slot: "budget", value: { type: "confirm", confirmed: true } },
        fingerprint: "abc123",
        door: "focusSessions.answerOutput",
        workspaceId: ID2,
        viewContext: { typeKey: "forged" },
      })
    ).toEqual({
      ok: true,
      payload: {
        action: "answer-ask",
        subjectId: ID,
        input: { slot: "budget", value: { type: "confirm", confirmed: true } },
        fingerprint: "abc123",
      },
    });
    // Every field is required: no fingerprint, no act (nothing unchecked).
    for (const missing of ["action", "subjectId", "input", "fingerprint"]) {
      const payload: Record<string, unknown> = {
        action: "answer-ask",
        subjectId: ID,
        input: { slot: "budget" },
        fingerprint: "abc123",
      };
      delete payload[missing];
      expect(pickBridgeWritePayload("act", payload)).toEqual({
        ok: false,
        error: `"act" needs ${missing}.`,
      });
    }
    expect(
      pickBridgeWritePayload("act", {
        action: "answer-ask",
        subjectId: ID,
        input: JSON.parse('{"__proto__": {"x": 1}}') as unknown,
        fingerprint: "abc123",
      })
    ).toEqual({ ok: false, error: 'input has a "__proto__" key.' });
  });
});

describe("pickBridgeFields: the one checker of the field rules", () => {
  it("a text field takes an answer's words, up to its own limit", () => {
    const rules = { words: "text" } as const;
    expect(pickBridgeFields("x", rules, { words: "y".repeat(600) })).toEqual({
      ok: true,
      value: { words: "y".repeat(600) },
    });
    for (const words of ["", "y".repeat(CELL_BRIDGE_MAX_WRITE_TEXT + 1), 3])
      expect(pickBridgeFields("x", rules, { words }).ok, String(words)).toBe(
        false
      );
  });

  it("oneOf refuses a whole that names none of its fields", () => {
    expect(
      pickBridgeFields("x", { a: "string", b: "string" }, {}, ["a", "b"])
    ).toEqual({ ok: false, error: '"x" needs a or b.' });
  });
});

describe("who may write", () => {
  it("a page never writes; a module frame without a type does not either", () => {
    expect(
      cellBridgeWriteRefusal("create_entity", {
        mechanism: "page",
        identity: { typeKey: "cell:acme:board" },
      })
    ).toBe(CELL_BRIDGE_WRITE_REFUSED);
    expect(
      cellBridgeWriteRefusal("create_entity", {
        mechanism: "module",
        identity: { viewId: ID },
      })
    ).toBe(CELL_BRIDGE_WRITE_NEEDS_TYPE);
    expect(
      cellBridgeWriteRefusal("create_entity", {
        mechanism: "module",
        identity: { typeKey: "cell:acme:board", viewId: ID },
      })
    ).toBe(null);
    expect(
      cellBridgeWriteRefusal("documents.update", {
        mechanism: "module",
        identity: { typeKey: "cell:acme:board" },
      })
    ).toMatch(/not a change a view can ask for/);
  });
});

describe("the runs (frame contract 24)", () => {
  it("a playbook run names the playbook by id and its params; nothing chooses who runs it", () => {
    expect(
      pickBridgeWritePayload("run_playbook", {
        playbookId: ID,
        params: { topic: "launch" },
        runOn: "synap_ai",
        handToAgentId: ID2,
        workspaceId: "spoof",
      })
    ).toEqual({
      ok: true,
      payload: { playbookId: ID, params: { topic: "launch" } },
    });
    expect(pickBridgeWritePayload("run_playbook", { playbookId: "x" })).toEqual(
      { ok: false, error: "playbookId must be an id." }
    );
    expect(pickBridgeWritePayload("run_playbook", {})).toEqual({
      ok: false,
      error: '"run_playbook" needs playbookId.',
    });
  });

  it("a capability run names its verb and its arguments, checked as JSON", () => {
    expect(
      pickBridgeWritePayload("run_capability", {
        verbId: "web.read",
        params: { url: "https://example.com" },
        trusted: true,
      })
    ).toEqual({
      ok: true,
      payload: { verbId: "web.read", params: { url: "https://example.com" } },
    });
    expect(
      pickBridgeWritePayload("run_capability", {
        verbId: "web.read",
        params: { bad: () => 1 },
      }).ok
    ).toBe(false);
    expect(pickBridgeWritePayload("run_capability", { params: {} })).toEqual({
      ok: false,
      error: '"run_capability" needs verbId.',
    });
  });
});

describe("cellMayAct: a host lets a frame act only for an installed cell that declares act", () => {
  it("installed and declaring act: yes; anything less: no", () => {
    const writes = [{ op: "document.room" }, { op: "act" }];
    expect(cellMayAct({ writes, trustLevel: "installed" })).toBe(true);
    // Code changed by another door demotes the row: it never acts.
    expect(cellMayAct({ writes, trustLevel: "generated" })).toBe(false);
    expect(cellMayAct({ writes, trustLevel: "trusted" })).toBe(false);
    expect(
      cellMayAct({ writes: [{ op: "document.room" }], trustLevel: "installed" })
    ).toBe(false);
    for (const row of [null, undefined, "act", { trustLevel: "installed" }])
      expect(cellMayAct(row)).toBe(false);
    expect(isCellBridgePersonWriteOp("act")).toBe(true);
    for (const op of ["create_entity", "document.room", "", null])
      expect(isCellBridgePersonWriteOp(op)).toBe(false);
  });
});

describe("the palette brain's writes (frame contract 39)", () => {
  const SPACE = "33333333-3333-4333-8333-333333333333";

  it("start_session carries the goal alone: never a space, a project or who works it", () => {
    expect(CELL_BRIDGE_WRITE_OPS.start_session).toEqual({ goal: "text!" });
    expect(
      pickBridgeWritePayload("start_session", {
        goal: "Ship the palette",
        workspaceId: SPACE,
        projectId: SPACE,
        agentIds: ["a"],
      })
    ).toEqual({ ok: true, payload: { goal: "Ship the palette" } });
    expect(pickBridgeWritePayload("start_session", {}).ok).toBe(false);
    expect(pickBridgeWritePayload("start_session", { goal: "" }).ok).toBe(
      false
    );
    expect(
      pickBridgeWritePayload("start_session", {
        goal: "x".repeat(CELL_BRIDGE_MAX_WRITE_TEXT + 1),
      }).ok
    ).toBe(false);
  });

  it("create_rule carries its words and a scope kind; the space is the host's", () => {
    expect(CELL_BRIDGE_WRITE_OPS.create_rule).toEqual({
      text: "text!",
      scope: "string",
    });
    expect(
      pickBridgeWritePayload("create_rule", {
        text: "Always tag invoices",
        scope: "workspace",
        workspaceId: SPACE,
      })
    ).toEqual({
      ok: true,
      payload: { text: "Always tag invoices", scope: "workspace" },
    });
    expect(pickBridgeWritePayload("create_rule", { scope: "pod" }).ok).toBe(
      false
    );
  });

  it("a rule's scope: the host's space for a space rule, the pod on a page in none, never a space the frame names", () => {
    expect(createRuleFrameScope(undefined, { workspaceId: SPACE })).toEqual({
      ok: true,
      scope: { kind: "workspace", workspaceId: SPACE },
    });
    expect(createRuleFrameScope(undefined, { workspaceId: null })).toEqual({
      ok: true,
      scope: { kind: "pod" },
    });
    expect(createRuleFrameScope("user", { workspaceId: SPACE })).toEqual({
      ok: true,
      scope: { kind: "user" },
    });
    expect(createRuleFrameScope("workspace", { workspaceId: null })).toEqual({
      ok: false,
      error: CREATE_RULE_NEEDS_SPACE,
    });
    expect(createRuleFrameScope("everyone", { workspaceId: SPACE }).ok).toBe(
      false
    );
  });

  it("run_command names the command by id and its inputs; each input is text", () => {
    expect(CELL_BRIDGE_WRITE_OPS.run_command).toEqual({
      commandId: "uuid!",
      argumentValues: "object",
    });
    expect(
      pickBridgeWritePayload("run_command", {
        commandId: ID,
        argumentValues: { topic: "pricing" },
        threadId: ID2,
      })
    ).toEqual({
      ok: true,
      payload: { commandId: ID, argumentValues: { topic: "pricing" } },
    });
    expect(
      pickBridgeWritePayload("run_command", { commandId: "nope" }).ok
    ).toBe(false);
    expect(commandArgumentValues({ topic: "pricing" })).toEqual({
      ok: true,
      values: { topic: "pricing" },
    });
    expect(commandArgumentValues(undefined)).toEqual({ ok: true, values: {} });
    expect(commandArgumentValues({ count: 3 }).ok).toBe(false);
    expect(commandArgumentValues({ nested: { a: "b" } }).ok).toBe(false);
  });

  it("none of them is a person-gesture op: each is governed by the view's trust", () => {
    for (const op of ["start_session", "create_rule", "run_command"])
      expect(isCellBridgePersonWriteOp(op)).toBe(false);
  });
});

describe("what the bar keeps (capture_text, keep_link: frame contract 69)", () => {
  it("capture_text carries the words alone: never a space, a project or a trust", () => {
    expect(CELL_BRIDGE_WRITE_OPS.capture_text).toEqual({ text: "text!" });
    expect(
      pickBridgeWritePayload("capture_text", {
        text: "call Sam about the lease",
        workspaceId: ID,
        projectId: ID,
        viewContext: { typeKey: "x" },
        trusted: true,
      })
    ).toEqual({ ok: true, payload: { text: "call Sam about the lease" } });
    expect(pickBridgeWritePayload("capture_text", {}).ok).toBe(false);
    expect(pickBridgeWritePayload("capture_text", { text: "" }).ok).toBe(false);
    expect(pickBridgeWritePayload("capture_text", { text: 3 }).ok).toBe(false);
    expect(
      pickBridgeWritePayload("capture_text", {
        text: "x".repeat(CELL_BRIDGE_MAX_WRITE_TEXT + 1),
      }).ok
    ).toBe(false);
  });

  it("keep_link carries one url, up to the text limit (a long link is not cut at 500)", () => {
    expect(CELL_BRIDGE_WRITE_OPS.keep_link).toEqual({ url: "text!" });
    const long = `https://example.com/${"a".repeat(1500)}`;
    expect(
      pickBridgeWritePayload("keep_link", {
        url: long,
        workspaceId: ID,
        readNow: true,
        note: "x",
      })
    ).toEqual({ ok: true, payload: { url: long } });
    expect(pickBridgeWritePayload("keep_link", {}).ok).toBe(false);
    expect(
      pickBridgeWritePayload("keep_link", {
        url: "h".repeat(CELL_BRIDGE_MAX_WRITE_TEXT + 1),
      }).ok
    ).toBe(false);
  });

  it("neither is a person-gesture op: both are governed by the view's trust", () => {
    for (const op of ["capture_text", "keep_link"])
      expect(isCellBridgePersonWriteOp(op)).toBe(false);
  });

  it("only capture_text, keep_link and send_line wait longer than the usual; a wait that ran out never says 'not saved'", () => {
    expect(CELL_BRIDGE_WRITE_WAIT_MS).toEqual({
      capture_text: 90_000,
      keep_link: 30_000,
      send_line: 30_000,
    });
    expect(CELL_BRIDGE_WRITE_WAIT_OVER).toMatch(/not known whether/i);
    expect(CELL_BRIDGE_WRITE_WAIT_OVER).not.toMatch(/not saved\./i);
  });
});

describe("what the bar makes (create_document, create_view: frame contract 76)", () => {
  it("create_document carries a title alone: never a space, a project, a type or a trust", () => {
    expect(CELL_BRIDGE_WRITE_OPS.create_document).toEqual({ title: "string" });
    expect(
      pickBridgeWritePayload("create_document", {
        title: "Plan",
        workspaceId: ID,
        projectId: ID,
        type: "html",
        viewContext: { typeKey: "x" },
      })
    ).toEqual({ ok: true, payload: { title: "Plan" } });
    // No title is fine: the create door names it.
    expect(pickBridgeWritePayload("create_document", {})).toEqual({
      ok: true,
      payload: {},
    });
    expect(pickBridgeWritePayload("create_document", { title: "" }).ok).toBe(
      false
    );
    expect(pickBridgeWritePayload("create_document", { title: 3 }).ok).toBe(
      false
    );
  });

  it("create_view needs a type; the name and the kind are optional, and nothing else gets through", () => {
    expect(CELL_BRIDGE_WRITE_OPS.create_view).toEqual({
      type: "string!",
      name: "string",
      profileSlug: "string",
    });
    expect(
      pickBridgeWritePayload("create_view", {
        type: "kanban",
        name: "Deals",
        profileSlug: "deal",
        workspaceId: ID,
        scopeProfileIds: [ID],
        source: "ai",
      })
    ).toEqual({
      ok: true,
      payload: { type: "kanban", name: "Deals", profileSlug: "deal" },
    });
    expect(pickBridgeWritePayload("create_view", { type: "table" }).ok).toBe(
      true
    );
    expect(pickBridgeWritePayload("create_view", {}).ok).toBe(false);
    expect(pickBridgeWritePayload("create_view", { type: "" }).ok).toBe(false);
    expect(
      pickBridgeWritePayload("create_view", { type: "table", name: 3 }).ok
    ).toBe(false);
  });

  it("neither is a person-gesture op: both are governed by the view's trust", () => {
    for (const op of ["create_document", "create_view"])
      expect(isCellBridgePersonWriteOp(op)).toBe(false);
  });

  it("the views a frame may make are the pod's catalogue of what a person creates: a whiteboard in, the branch tree and the pipeline out", () => {
    expect(CREATE_VIEW_FRAME_TYPES).toContain("whiteboard");
    expect(CREATE_VIEW_FRAME_TYPES).toContain("table");
    expect(CREATE_VIEW_FRAME_TYPES).not.toContain("branch_tree");
    expect(CREATE_VIEW_FRAME_TYPES).not.toContain("pipeline");
  });

  it("createViewFrameType refuses a type that cannot be made, names a view by its type, and says which types need a kind", () => {
    expect(createViewFrameType("whiteboard", undefined)).toEqual({
      ok: true,
      type: "whiteboard",
      name: "Whiteboard",
      needsKind: false,
    });
    expect(createViewFrameType("table", "  Deals ")).toEqual({
      ok: true,
      type: "table",
      name: "Deals",
      needsKind: true,
    });
    for (const type of ["nonsense", "branch_tree", "pipeline", "__proto__"])
      expect(createViewFrameType(type, undefined).ok).toBe(false);
    expect(createViewFrameType("whiteboard", "x".repeat(101)).ok).toBe(false);
    expect(createViewFrameType("whiteboard", "x".repeat(100)).ok).toBe(true);
  });
});

describe("a line sent in the person's name (send_line, frame contract 72)", () => {
  const REQUEST = "33333333-3333-4333-8333-333333333333";
  const line = (extra: Record<string, unknown> = {}) => ({
    targetKind: "track",
    targetId: ID,
    text: "ship it on Friday",
    clientRequestId: REQUEST,
    ...extra,
  });

  it("carries the target, the words, the request id and the answered question, in that table", () => {
    expect(CELL_BRIDGE_WRITE_OPS.send_line).toEqual({
      targetKind: "string!",
      targetId: "uuid!",
      text: "text!",
      clientRequestId: "uuid!",
      answering: "uuid",
    });
  });

  it("keeps its own fields (answering absent stays absent) and drops the lens, the trust and the rest", () => {
    expect(
      pickBridgeWritePayload(
        "send_line",
        line({
          workspaceId: ID,
          projectId: ID,
          viewContext: { typeKey: "forged" },
          trusted: true,
          source: "agent",
        })
      )
    ).toEqual({ ok: true, payload: line() });
    const withAnswer = pickBridgeWritePayload(
      "send_line",
      line({ answering: ID2 })
    );
    expect(withAnswer).toEqual({
      ok: true,
      payload: line({ answering: ID2 }),
    });
  });

  it("refuses the whole write for a missing field, a bad id or words past the limit", () => {
    for (const missing of [
      "targetKind",
      "targetId",
      "text",
      "clientRequestId",
    ]) {
      const rest: Record<string, unknown> = line();
      delete rest[missing];
      expect(pickBridgeWritePayload("send_line", rest).ok).toBe(false);
    }
    expect(
      pickBridgeWritePayload("send_line", line({ targetId: "x" })).ok
    ).toBe(false);
    expect(
      pickBridgeWritePayload("send_line", line({ clientRequestId: "x" })).ok
    ).toBe(false);
    // An optional id that is given must still be an id.
    expect(
      pickBridgeWritePayload("send_line", line({ answering: "x" })).ok
    ).toBe(false);
    expect(pickBridgeWritePayload("send_line", line({ answering: 3 })).ok).toBe(
      false
    );
    expect(pickBridgeWritePayload("send_line", line({ text: "" })).ok).toBe(
      false
    );
    expect(
      pickBridgeWritePayload(
        "send_line",
        line({ text: "x".repeat(CELL_BRIDGE_MAX_WRITE_TEXT + 1) })
      ).ok
    ).toBe(false);
    expect(pickBridgeWritePayload("send_line", null).ok).toBe(false);
  });

  it("speaks in the person's name: a person-gesture op, so only a Synap bundle may declare it and only an acting frame sends it", () => {
    expect(isCellBridgePersonWriteOp("send_line")).toBe(true);
    // Its installed row declares it: it may send a line; a demoted row never.
    const writes = [{ op: "send_line" }];
    const row = (trustLevel: string) => ({ writes, trustLevel });
    expect(cellMaySendPersonOp(row("installed"), "send_line")).toBe(true);
    expect(cellMaySendPersonOp(row("generated"), "send_line")).toBe(false);
    expect(cellMaySendPersonOp(row("trusted"), "send_line")).toBe(false);
    // And nothing else: a cell that sends a line never approves a request.
    expect(cellMayAct(row("installed"))).toBe(false);
    expect(cellMaySendPersonOp(row("installed"), "attach_file")).toBe(false);
    // Declaring `act` does not let it speak either.
    expect(
      cellMaySendPersonOp(
        { writes: [{ op: "act" }], trustLevel: "installed" },
        "send_line"
      )
    ).toBe(false);
    // An op any view may send is not a person's op.
    expect(
      cellMaySendPersonOp(
        { writes: [{ op: "create_entity" }], trustLevel: "installed" },
        "create_entity"
      )
    ).toBe(false);
  });
});

describe("a deck's save (save_slides, frame contract 66)", () => {
  const save = (deck: unknown, baseRevision: unknown = 3) =>
    pickBridgeWritePayload("save_slides", {
      documentId: ID,
      baseRevision,
      deck,
    });

  it("carries a deck past what an action may hold, up to its own limit", () => {
    const deck = { words: "x".repeat(CELL_BRIDGE_MAX_PROPERTIES_CHARS * 2) };
    expect(save(deck)).toMatchObject({ ok: true, payload: { deck } });
    expect(
      save({ words: "x".repeat(CELL_BRIDGE_MAX_STRUCTURE_CHARS) })
    ).toMatchObject({ ok: false, error: expect.stringContaining("too large") });
  });

  it("needs a revision and an object, and drops what it does not name", () => {
    expect(save({}, 0).ok).toBe(false);
    expect(save("<h1>Mine</h1>").ok).toBe(false);
    expect(save([]).ok).toBe(false);
    const picked = pickBridgeWritePayload("save_slides", {
      documentId: ID,
      baseRevision: 1,
      deck: {},
      html: "<script>",
    });
    expect(picked.ok && Object.keys(picked.payload).sort()).toEqual([
      "baseRevision",
      "deck",
      "documentId",
    ]);
  });

  it("a page's words, as deep as they stand, are let through; a trap is not", () => {
    const runs = [{ text: "Hi", bold: true }];
    const blocks = [
      { kind: "text", lines: [{ kind: "p", runs }] },
      { kind: "table", rows: [[runs]] },
    ];
    const page = {
      sections: [{ rows: [{ columns: [{ blocks }] }] }],
    };
    const base = { documentId: ID, baseRevision: 3 };
    expect(pickBridgeWritePayload("save_page", { ...base, page })).toEqual({
      ok: true,
      payload: { ...base, page },
    });
    let deep: Record<string, unknown> = {};
    for (let i = 0; i < 40; i += 1) deep = { deep };
    expect(
      pickBridgeWritePayload("save_page", { ...base, page: deep })
    ).toMatchObject({ ok: false, error: expect.stringContaining("nested") });
  });

  it("a page is saved under the same rules (save_page, frame contract 73)", () => {
    const page = { words: "x".repeat(CELL_BRIDGE_MAX_PROPERTIES_CHARS * 2) };
    const base = { documentId: ID, baseRevision: 3 };
    expect(
      pickBridgeWritePayload("save_page", { ...base, page, html: "<b>" })
    ).toEqual({ ok: true, payload: { ...base, page } });
    for (const bad of ["<h1>Mine</h1>", [], undefined])
      expect(
        pickBridgeWritePayload("save_page", { ...base, page: bad }).ok
      ).toBe(false);
  });
});

describe("what may be saved can be read again", () => {
  it("a page or a deck as large as a save takes is answered whole", () => {
    const largest = { words: "" };
    largest.words = "x".repeat(
      CELL_BRIDGE_MAX_STRUCTURE_CHARS - JSON.stringify(largest).length
    );
    expect(
      pickBridgeWritePayload("save_page", {
        documentId: ID,
        baseRevision: 1,
        page: largest,
      }).ok
    ).toBe(true);
    const answer = { state: "ready", page: largest, revision: 123_456_789 };
    for (const op of ["pageLayout.get", "slides.get"] as const)
      expect(cellBridgeAnswerCap(op)).toBeGreaterThan(
        JSON.stringify(answer).length
      );
  });
});
