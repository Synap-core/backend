/**
 * The room gate keeps a presence ticket's principal (0488, `selfRoomOnly`) in
 * its own `user:<id>` room and the channel rooms the door admits it to
 * (frame contract 46: pod admin relays the room its page shows into the room
 * cell's frame), for EVERY caller of the gate: `canPrincipalJoinRoom`
 * (handshake rooms, `join-room`) and `decidePrincipalJoinRoom` (the presence
 * sweep). The rule sits in `room-authz.ts`, before any read, so a future
 * caller cannot skip it the way it could when only `mayJoinPresenceRoom`
 * held it.
 *
 * The access door is mocked to ADMIT everything: a refusal below is the
 * self-room rule's, never the door's; a channel room is the DOOR's to decide
 * (a door that refuses it refuses the ticket's socket too). CONTROL: the same
 * rooms for a plain session principal reach the door and are admitted.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { databaseMock } from "@synap/database/testing";

const door = vi.hoisted(() => ({
  canJoinRoom: vi.fn(async () => true),
  canRead: vi.fn(async () => true),
}));

vi.mock("@synap/database", (importOriginal) =>
  databaseMock(importOriginal, { db: {} })
);
vi.mock("../vendor/document-access.js", () => ({}));
vi.mock("../vendor/access-door.js", () => ({
  canJoinRoom: door.canJoinRoom,
  canRead: door.canRead,
  userPrincipal: (userId: string) => ({ userId }),
}));

import {
  canPrincipalJoinRoom,
  decidePrincipalJoinRoom,
  type RealtimePrincipal,
} from "../room-authz.js";

const presence: RealtimePrincipal = {
  kind: "user",
  userId: "u1",
  selfRoomOnly: true,
};
const session: RealtimePrincipal = { kind: "user", userId: "u1" };
const OTHER_ROOMS = [
  "workspace:ws1",
  "view:workspace:ws1",
  "user:u2",
  "doc:d1",
  // A bare prefix names no channel: refused, never sent to the door.
  "channel:",
  // Not the channel prefix, only like it.
  "channels:c1",
  "channel-c1",
];
const CHANNEL_ROOMS = ["channel:c1", "channel:c2"];

beforeEach(() => vi.clearAllMocks());

describe("a selfRoomOnly principal joins its own user room and nothing else", () => {
  it("canPrincipalJoinRoom refuses every other room, without asking the door", async () => {
    for (const room of OTHER_ROOMS) {
      expect(await canPrincipalJoinRoom(room, presence), room).toBe(false);
    }
    expect(await canPrincipalJoinRoom("user:u1", presence)).toBe(true);
    expect(door.canJoinRoom).not.toHaveBeenCalled();
  });

  it("decidePrincipalJoinRoom (the sweep's) refuses the same, without asking the door", async () => {
    for (const room of OTHER_ROOMS) {
      expect(await decidePrincipalJoinRoom(room, presence), room).toBe(false);
    }
    expect(await decidePrincipalJoinRoom("user:u1", presence)).toBe(true);
    expect(door.canRead).not.toHaveBeenCalled();
  });

  it("a channel room goes to the door, for the gate and the sweep: admitted only when the door admits it", async () => {
    for (const room of CHANNEL_ROOMS) {
      expect(await canPrincipalJoinRoom(room, presence), room).toBe(true);
      expect(await decidePrincipalJoinRoom(room, presence), room).toBe(true);
    }
    expect(door.canJoinRoom).toHaveBeenCalledTimes(CHANNEL_ROOMS.length);
    expect(door.canRead).toHaveBeenCalledTimes(CHANNEL_ROOMS.length);
    // A channel the person may not read: the door refuses, so does the gate
    // (and the sweep makes an open socket leave it).
    door.canJoinRoom.mockResolvedValueOnce(false);
    door.canRead.mockResolvedValueOnce(false);
    expect(await canPrincipalJoinRoom("channel:c3", presence)).toBe(false);
    expect(await decidePrincipalJoinRoom("channel:c3", presence)).toBe(false);
  });

  it("CONTROL: a session principal's rooms go to the door, which admits them", async () => {
    const rooms = [...OTHER_ROOMS, ...CHANNEL_ROOMS];
    for (const room of rooms) {
      expect(await canPrincipalJoinRoom(room, session), room).toBe(true);
      expect(await decidePrincipalJoinRoom(room, session), room).toBe(true);
    }
    expect(door.canJoinRoom).toHaveBeenCalledTimes(rooms.length);
    expect(door.canRead).toHaveBeenCalledTimes(rooms.length);
  });
});
