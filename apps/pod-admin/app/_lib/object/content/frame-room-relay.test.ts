/**
 * The host's relay of a frame's live room (`frame-room-relay.ts`): a frame
 * document and a "server" document converge through it, in both directions;
 * the frame is the room's participant (its clientID, the host stamps its
 * `user`, the host holds no presence of its own); nothing the frame sends
 * is applied while the room takes no edit from it, and every contract
 * violation closes the relay with a failure instead of dropping an edit.
 */
import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import {
  Awareness,
  applyAwarenessUpdate,
  encodeAwarenessUpdate,
} from "y-protocols/awareness";
import {
  FRAME_ROOM_MAX_UPDATE_BYTES,
  type FrameRoomHostMessage,
  type FrameRoomState,
} from "@synap-core/types/cell-bridge";
import {
  createFrameRoomRelay,
  type FrameRoomRelayEnd,
  type RoomConnectionEvents,
  type RoomWriteBackAnswer,
} from "./frame-room-relay";

const HOST_ORIGIN = "from-host";
const SERVER = "from-server";
const PERSON = { id: "u-person", name: "Ada", tint: "var(--synap-identity-3)" };

/** A relay wired to a fake server room and a fake frame. */
function setup(
  opts: {
    writeBack?: (input: {
      markdown: string;
      baseRevision: number;
    }) => Promise<RoomWriteBackAnswer>;
    readOnly?: boolean;
  } = {}
) {
  const server = new Y.Doc();
  const frame = new Y.Doc();
  const frameAwareness = new Awareness(frame);
  const posts: FrameRoomHostMessage[] = [];
  const states: FrameRoomState[] = [];
  const ends: FrameRoomRelayEnd[] = [];
  let events: RoomConnectionEvents | null = null;
  let hostDoc: Y.Doc | null = null;
  let hostAwareness: Awareness | null = null;
  let destroyed = 0;
  const opened: unknown[][] = [];
  const writes: { markdown: string; baseRevision: number }[] = [];

  const relay = createFrameRoomRelay({
    post: (m) => {
      posts.push(m);
      // The frame applies what the host hands it.
      if (m.type === "synap:room:update")
        Y.applyUpdate(frame, m.update, HOST_ORIGIN);
      if (m.type === "synap:room:awareness")
        applyAwarenessUpdate(frameAwareness, m.update, HOST_ORIGIN);
      if (m.type === "synap:room:state") states.push(m.state);
    },
    user: PERSON,
    onEnd: (e) => ends.push(e),
    ...(opts.readOnly ? { readOnly: true } : {}),
    writeBack: async (input) => {
      writes.push(input);
      return opts.writeBack
        ? opts.writeBack(input)
        : { ok: true, revision: input.baseRevision + 1 };
    },
    open: (args) => {
      opened.push(Object.keys(args).sort());
      events = args.events;
      hostDoc = args.doc;
      hostAwareness = args.awareness;
      // The fake server: both documents kept in step.
      Y.applyUpdate(args.doc, Y.encodeStateAsUpdate(server), SERVER);
      args.doc.on("update", (u: Uint8Array, origin: unknown) => {
        if (origin !== SERVER) Y.applyUpdate(server, u, "to-server");
      });
      server.on("update", (u: Uint8Array, origin: unknown) => {
        if (origin !== "to-server") Y.applyUpdate(args.doc, u, SERVER);
      });
      return { destroy: () => void (destroyed += 1) };
    },
  });

  // The frame's own edits go to the relay, as its provider sends them.
  frame.on("update", (u: Uint8Array, origin: unknown) => {
    if (origin !== HOST_ORIGIN)
      relay.receive({ type: "synap:room:update", v: 1, update: u });
  });

  return {
    relay,
    server,
    frame,
    frameAwareness,
    posts,
    states,
    ends,
    writes,
    opened,
    events: () => events!,
    hostDoc: () => hostDoc!,
    hostAwareness: () => hostAwareness!,
    destroyed: () => destroyed,
    open: () =>
      relay.receive({
        type: "synap:room:open",
        v: 1,
        clientId: frame.clientID,
      }),
  };
}

const text = (doc: Y.Doc) => doc.getText("body").toString();

describe("the room relay: both ways", () => {
  it("a frame edit reaches the room and a room edit reaches the frame, never echoed", () => {
    const t = setup();
    t.server.getText("body").insert(0, "hello");
    t.open();
    expect(text(t.frame)).toBe("hello");
    t.events().access({ access: "edit" });
    t.events().synced();

    t.frame.getText("body").insert(5, " world");
    expect(text(t.server)).toBe("hello world");

    const before = t.posts.length;
    t.server.getText("body").insert(0, ">");
    expect(text(t.frame)).toBe(">hello world");
    // Only the server's change came back, once.
    expect(
      t.posts.slice(before).filter((m) => m.type === "synap:room:update")
    ).toHaveLength(1);
    expect(t.ends).toEqual([]);
  });

  it("tells the frame connecting, its access and synced, in the server's words", () => {
    const t = setup();
    t.open();
    t.events().access({ access: "read", reason: "editor-outdated" });
    t.events().synced();
    t.events().offline();
    expect(t.states).toEqual([
      { status: "connecting" },
      { status: "access", access: "read", reason: "editor-outdated" },
      { status: "synced" },
      { status: "offline" },
    ]);
  });

  it("a second open (the frame remounted) is answered with the whole state again", () => {
    const t = setup();
    t.server.getText("body").insert(0, "kept");
    t.open();
    t.events().access({ access: "edit" });
    t.events().synced();
    const before = t.posts.length;
    t.open();
    const again = t.posts.slice(before);
    expect(again[0]?.type).toBe("synap:room:update");
    const fresh = new Y.Doc();
    Y.applyUpdate(fresh, (again[0] as { update: Uint8Array }).update);
    expect(text(fresh)).toBe("kept");
    expect(again.filter((m) => m.type === "synap:room:state")).toEqual([
      { type: "synap:room:state", v: 1, state: { status: "synced" } },
      {
        type: "synap:room:state",
        v: 1,
        state: { status: "access", access: "edit" },
      },
    ]);
    // One connection for the life of the join.
    expect(t.opened).toHaveLength(1);
  });

  it("the frame cannot name the room: the connection gets nothing from its message", () => {
    const t = setup();
    t.relay.receive({
      type: "synap:room:open",
      v: 1,
      clientId: t.frame.clientID,
      documentId: "another-document",
      room: "whiteboard-another-document",
    });
    expect(t.opened).toEqual([["awareness", "doc", "events"]]);
  });
});

describe("the room relay: the frame is the participant", () => {
  it("publishes the frame's presence under ITS clientID, with the host's user, and holds none of its own", () => {
    const t = setup();
    t.open();
    t.events().access({ access: "edit" });
    const room = t.hostAwareness();
    expect(room.getLocalState()).toBeNull();
    expect(room.getStates().has(t.hostDoc().clientID)).toBe(false);
    expect(room.getStates().get(t.frame.clientID)).toEqual({
      user: PERSON,
      cursor: null,
    });

    t.relay.receive({
      type: "synap:room:presence",
      v: 1,
      cursor: { anchor: { item: 1 }, head: { item: 2 } },
      user: { id: "someone-else", name: "Mallory" },
    });
    expect(room.getStates().get(t.frame.clientID)).toEqual({
      user: PERSON,
      cursor: { anchor: { item: 1 }, head: { item: 2 } },
    });
  });

  it("hands the frame every other client's presence, never its own", () => {
    const t = setup();
    t.open();
    const desk = new Y.Doc();
    const deskAwareness = new Awareness(desk);
    deskAwareness.setLocalState({ user: { id: "u2", name: "Bea" } });
    applyAwarenessUpdate(
      t.hostAwareness(),
      encodeAwarenessUpdate(deskAwareness, [desk.clientID]),
      SERVER
    );
    expect(t.frameAwareness.getStates().get(desk.clientID)).toEqual({
      user: { id: "u2", name: "Bea" },
    });
    // The frame's own state is never handed back to it (its local one stays).
    const awarenessPosts = t.posts.filter(
      (m) => m.type === "synap:room:awareness"
    );
    for (const m of awarenessPosts) {
      const probe = new Awareness(new Y.Doc());
      applyAwarenessUpdate(probe, (m as { update: Uint8Array }).update, null);
      expect(probe.getStates().has(t.frame.clientID)).toBe(false);
    }
  });

  it("refuses a clientID another room client already holds", () => {
    const t = setup();
    const desk = new Y.Doc();
    const deskAwareness = new Awareness(desk);
    deskAwareness.setLocalState({ user: { id: "u2", name: "Bea" } });
    t.open();
    applyAwarenessUpdate(
      t.hostAwareness(),
      encodeAwarenessUpdate(deskAwareness, [desk.clientID]),
      SERVER
    );
    t.relay.receive({ type: "synap:room:open", v: 1, clientId: desk.clientID });
    expect(t.ends).toEqual([
      {
        reason: "violation",
        violation:
          "synap:room:open named a client id another room client holds.",
      },
    ]);
  });

  it("leaving takes the frame's presence out of the room before the connection goes", () => {
    const t = setup();
    t.open();
    const room = t.hostAwareness();
    const seen: string[] = [];
    room.on("update", (c: { removed: number[] }) => {
      if (c.removed.includes(t.frame.clientID))
        seen.push(`frame left (connection destroyed ${t.destroyed()}x)`);
    });
    t.relay.receive({ type: "synap:room:close", v: 1 });
    expect(seen).toEqual(["frame left (connection destroyed 0x)"]);
    expect(t.destroyed()).toBe(1);
  });
});

describe("the room relay: nothing applied without edit, every violation closes", () => {
  it("an update while the room is read-only closes the relay and changes nothing", () => {
    const t = setup();
    t.server.getText("body").insert(0, "safe");
    t.open();
    t.events().access({ access: "read" });
    t.frame.getText("body").insert(0, "x");
    expect(text(t.server)).toBe("safe");
    expect(t.states.at(-1)).toEqual({ status: "refused", reason: "failed" });
    expect(t.ends).toEqual([
      {
        reason: "violation",
        violation:
          "synap:room:update came while the room takes no edit from this frame.",
      },
    ]);
    expect(t.destroyed()).toBe(1);
  });

  it("an update before the server's verdict closes it too", () => {
    const t = setup();
    t.open();
    t.frame.getText("body").insert(0, "early");
    expect(text(t.server)).toBe("");
    expect(t.ends[0]?.reason).toBe("violation");
  });

  it("an update before open closes it", () => {
    const t = setup();
    t.frame.getText("body").insert(0, "x");
    expect(t.ends).toEqual([
      {
        reason: "violation",
        violation: "synap:room:update came before synap:room:open.",
      },
    ]);
  });

  it("an oversize, a malformed and a broken update each close it", () => {
    const big = setup();
    big.open();
    big.events().access({ access: "edit" });
    big.relay.receive({
      type: "synap:room:update",
      v: 1,
      update: new Uint8Array(FRAME_ROOM_MAX_UPDATE_BYTES + 1),
    });
    expect(big.ends[0]?.reason).toBe("violation");

    const bad = setup();
    bad.open();
    bad.events().access({ access: "edit" });
    bad.relay.receive({ type: "synap:room:update", v: 1, update: "AAAA" });
    expect(bad.ends[0]?.reason).toBe("violation");

    const broken = setup();
    broken.open();
    broken.events().access({ access: "edit" });
    const other = new Y.Doc();
    other.getText("body").insert(0, "a long enough text to cut in half");
    const whole = Y.encodeStateAsUpdate(other);
    broken.relay.receive({
      type: "synap:room:update",
      v: 1,
      update: whole.slice(0, Math.floor(whole.length / 2)),
    });
    expect(broken.ends).toEqual([
      {
        reason: "violation",
        violation: "synap:room:update is not an update of this document.",
      },
    ]);
  });

  it("a presence flood closes it", () => {
    const ends: FrameRoomRelayEnd[] = [];
    // Same clock for every message: the 21st inside one second is one too many.
    const relay = createFrameRoomRelay({
      post: () => {},
      open: () => ({ destroy: () => {} }),
      writeBack: async () => ({ ok: false, refused: "failed" }),
      onEnd: (e) => ends.push(e),
      now: () => 1000,
    });
    relay.receive({ type: "synap:room:open", v: 1, clientId: 42 });
    for (let i = 0; i < 20; i += 1)
      relay.receive({ type: "synap:room:presence", v: 1, cursor: null });
    expect(ends).toEqual([]);
    relay.receive({ type: "synap:room:presence", v: 1, cursor: null });
    expect(ends).toEqual([
      { reason: "violation", violation: "synap:room:presence came too often." },
    ]);
  });

  it("a message of another protocol is not the relay's", () => {
    const t = setup();
    expect(t.relay.receive({ type: "synap:query", id: "1" })).toBe(false);
    expect(t.ends).toEqual([]);
  });

  it("a refused room ends the relay and says why", () => {
    const t = setup();
    t.open();
    t.events().refused("not-found");
    expect(t.states.at(-1)).toEqual({ status: "refused", reason: "not-found" });
    expect(t.ends).toEqual([{ reason: "refused", refusal: "not-found" }]);
  });
});

describe("the room relay: write-back", () => {
  it("saves the frame's markdown while it may edit and answers the revision", async () => {
    const t = setup();
    t.open();
    t.events().access({ access: "edit" });
    t.relay.receive({
      type: "synap:room:writeback",
      v: 1,
      markdown: "# Plan",
      baseRevision: 4,
    });
    await new Promise((r) => setTimeout(r, 0));
    expect(t.writes).toEqual([{ markdown: "# Plan", baseRevision: 4 }]);
    expect(t.posts.at(-1)).toEqual({
      type: "synap:room:written",
      v: 1,
      revision: 5,
    });
  });

  it("a conflict is answered as a conflict", async () => {
    const t = setup({
      writeBack: async () => ({ ok: false, refused: "conflict" }),
    });
    t.open();
    t.events().access({ access: "edit" });
    t.relay.receive({
      type: "synap:room:writeback",
      v: 1,
      markdown: "x",
      baseRevision: 2,
    });
    await new Promise((r) => setTimeout(r, 0));
    expect(t.posts.at(-1)).toEqual({
      type: "synap:room:written",
      v: 1,
      refused: "conflict",
    });
  });

  it("a second write-back while one is saving closes the relay", () => {
    const t = setup({ writeBack: () => new Promise(() => {}) });
    t.open();
    t.events().access({ access: "edit" });
    const wb = {
      type: "synap:room:writeback",
      v: 1,
      markdown: "x",
      baseRevision: 2,
    };
    t.relay.receive(wb);
    t.relay.receive(wb);
    expect(t.ends[0]?.reason).toBe("violation");
  });

  it("a write-back while the room is read-only saves nothing and closes", () => {
    const t = setup();
    t.open();
    t.events().access({ access: "read" });
    t.relay.receive({
      type: "synap:room:writeback",
      v: 1,
      markdown: "x",
      baseRevision: 2,
    });
    expect(t.writes).toEqual([]);
    expect(t.ends[0]?.reason).toBe("violation");
  });
});

describe("the room relay: read-only, a frame that draws a proposed state", () => {
  it("sees the room live, says read whatever the server's verdict, and takes no edit", () => {
    const t = setup({ readOnly: true });
    t.server.getText("body").insert(0, "board");
    t.open();
    t.events().access({ access: "edit" });
    t.events().synced();
    expect(text(t.frame)).toBe("board");
    expect(t.states).toContainEqual({ status: "access", access: "read" });
    expect(t.states).not.toContainEqual({ status: "access", access: "edit" });
    // The room still reaches the frame.
    t.server.getText("body").insert(5, "!");
    expect(text(t.frame)).toBe("board!");
    // A frame edit is the violation it is under `read`: nothing reaches the room.
    t.frame.getText("body").insert(0, "x");
    expect(text(t.server)).toBe("board!");
    expect(t.ends[0]?.reason).toBe("violation");
  });

  it("saves no write-back even when the server would take one", () => {
    const t = setup({ readOnly: true });
    t.open();
    t.events().access({ access: "edit" });
    t.relay.receive({
      type: "synap:room:writeback",
      v: 1,
      markdown: "x",
      baseRevision: 2,
    });
    expect(t.writes).toEqual([]);
    expect(t.ends[0]?.reason).toBe("violation");
  });
});
