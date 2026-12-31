import { describe, expect, it } from "vitest";
import {
  UNCHOSEN_VIEWERS,
  UNCHOSEN_VIEWER_CHOICES,
} from "@synap-core/types/grants";
import { pickerOptions, type PickerRole } from "./team-role-options";

const row = (systemKey: string, base: string): PickerRole => ({
  id: systemKey,
  name: systemKey,
  systemKey,
  base,
  forPeople: true,
});
const ROWS = [
  row("owner", "owner"),
  row("admin", "admin"),
  row("editor", "editor"),
  row("viewer", "viewer"),
  row("member", "viewer"),
];

describe("the roles a seat's picker offers", () => {
  it("at the pod: Member, or Viewer; never Editor nor an admin", () => {
    expect(pickerOptions(ROWS, "pod", "member").map((o) => o.role.id)).toEqual([
      "member",
      "viewer",
    ]);
  });

  it("a viewer nobody chose shows the role the pod reads for them, whatever that is set to", () => {
    const shown = (place: "space" | "project", chosen: boolean) =>
      pickerOptions(ROWS, place, "viewer", chosen).find((o) => o.asSeat)?.role
        .id;
    const was = UNCHOSEN_VIEWERS.until;
    try {
      const seen = UNCHOSEN_VIEWER_CHOICES.map((until) => {
        UNCHOSEN_VIEWERS.until = until;
        return [until, shown("space", false), shown("project", false)];
      });
      expect(seen).toEqual([
        ["as_before", "member", "viewer"],
        ["views", "viewer", "viewer"],
        ["members", "member", "member"],
      ]);
      expect(shown("space", true)).toBe("viewer");
    } finally {
      UNCHOSEN_VIEWERS.until = was;
    }
  });
});
