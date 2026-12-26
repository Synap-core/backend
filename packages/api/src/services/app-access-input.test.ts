/** The v2 access wire schema keeps every part the service reads (W3d). */
import { describe, expect, it } from "vitest";
import { AppAccessInputSchema } from "./app-access-input.js";

const SPACE = "7f1c2a4e-5b6d-4e8f-9a0b-1c2d3e4f5a6b";
const access = (write: Record<string, unknown>) => ({
  version: 2,
  permissions: ["entity.person.read", "entity.person.create"],
  read: { spaces: [SPACE], projects: [] },
  write: { spaces: [SPACE], projects: [], ...write },
});

describe("AppAccessInputSchema.write.podPlace (decision 097415a5)", () => {
  it("keeps the writes given at the pod place: a stripped key would drop the person's tick", () => {
    expect(
      AppAccessInputSchema.parse(access({ podPlace: ["entity.person.create"] }))
        .write.podPlace
    ).toEqual(["entity.person.create"]);
  });

  it("an access without it parses as before", () => {
    expect(AppAccessInputSchema.parse(access({})).write).toEqual({
      spaces: [SPACE],
      projects: [],
    });
  });

  it("refuses a pod place that is not a list of permissions (shape only; the ceiling judges the rest)", () => {
    expect(
      AppAccessInputSchema.safeParse(
        access({ podPlace: "entity.person.create" })
      ).success
    ).toBe(false);
    expect(
      AppAccessInputSchema.safeParse(access({ podPlace: [""] })).success
    ).toBe(false);
  });
});
