/**
 * The room gate keeps a presence ticket's principal (0488, `selfRoomOnly`) in
 * its own `user:<id>` room, for EVERY caller of the gate: `canPrincipalJoinRoom`
 * (handshake rooms, `join-room`) and `decidePrincipalJoinRoom` (the presence
 * sweep). The rule sits in `room-authz.ts`, before any read, so a future
 * caller cannot skip it the way it could when only `mayJoinPresenceRoom`
 * held it.
 *
 * The access door is mocked to ADMIT everything: a refusal below is the
 * self-room rule's, never the door's. CONTROL: the same rooms for a plain
 * session principal reach the door and are admitted.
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
  "channel:c1",
  "user:u2",
  "doc:d1",
];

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

  it("CONTROL: a session principal's rooms go to the door, which admits them", async () => {
    for (const room of OTHER_ROOMS) {
      expect(await canPrincipalJoinRoom(room, session), room).toBe(true);
      expect(await decidePrincipalJoinRoom(room, session), room).toBe(true);
    }
    expect(door.canJoinRoom).toHaveBeenCalledTimes(OTHER_ROOMS.length);
    expect(door.canRead).toHaveBeenCalledTimes(OTHER_ROOMS.length);
  });
});
