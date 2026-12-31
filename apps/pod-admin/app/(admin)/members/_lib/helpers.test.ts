import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  groupByRole,
  inviteExpiry,
  type PodMember,
  memberSpaces,
  membersOfSpace,
} from "./helpers";
import { POD_ROLES } from "../../../_lib/access/roles";

const member = (id: string, primaryRole: PodMember["primaryRole"]) =>
  ({
    id,
    email: `${id}@x.test`,
    name: null,
    avatarUrl: null,
    primaryRole,
    workspaceCount: 0,
    workspaces: [],
  }) satisfies PodMember;

describe("groupByRole", () => {
  it("groups by the role asked, in order, leaving empty roles out", () => {
    const people = [
      member("a", "editor"),
      member("b", "owner"),
      member("c", "editor"),
    ];
    // By pod role: the highest space role ("owner" of one space) says nothing.
    const podRole: Record<string, string> = {
      a: "owner",
      b: "member",
      c: "member",
    };
    expect(
      groupByRole(people, POD_ROLES, (m) => podRole[m.id]!).map((g) => [
        g.role,
        g.members.map((m) => m.id),
      ])
    ).toEqual([
      ["owner", ["a"]],
      ["member", ["b", "c"]],
    ]);
  });
});

describe("inviteExpiry", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-10-12T12:00:00Z"));
  });
  afterEach(() => vi.useRealTimers());

  it("says when a live invite runs out", () => {
    expect(inviteExpiry(new Date("2026-10-15T12:00:00Z"))).toBe(
      "expires in 3d"
    );
    expect(inviteExpiry("2026-10-12T15:00:00Z")).toBe("expires in 3h");
  });

  it("says expired once the moment has passed", () => {
    expect(inviteExpiry(new Date("2026-10-12T11:00:00Z"))).toBe("expired");
  });

  it("never renders an unparseable date as a time", () => {
    expect(inviteExpiry("not a date")).toBe("no expiry date");
  });
});

describe("a space's People door (?space=)", () => {
  const seat = (id: string, role: string) => ({
    id,
    name: id.toUpperCase(),
    role,
    joinedAt: "2026-01-01",
  });
  const person = (id: string, seats: ReturnType<typeof seat>[]) => ({
    id,
    email: `${id}@x.test`,
    name: id,
    avatarUrl: null,
    primaryRole: "owner" as const,
    workspaceCount: seats.length,
    workspaces: seats,
  });
  const all = [
    person("a", [seat("s1", "viewer"), seat("s2", "owner")]),
    person("b", [seat("s2", "owner")]),
  ];

  it("keeps the space's people, each under the role held there", () => {
    expect(membersOfSpace(all, "s1").map((m) => [m.id, m.primaryRole])).toEqual(
      [["a", "viewer"]]
    );
    expect(membersOfSpace(all, null).map((m) => m.id)).toEqual(["a", "b"]);
    expect(memberSpaces(all).map((s) => s.id)).toEqual(["s1", "s2"]);
  });
});
