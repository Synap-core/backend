/**
 * A pod holding only the public part of the bundle is told about the plan,
 * never that its renderers are older (no update helps); a full bundle, or a
 * pod that does not say, keeps the older words.
 */
import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

const h = vi.hoisted(() => ({ role: "member" }));
vi.mock("../../(admin)/components/side-nav-role", () => ({
  useConsoleRole: () => h.role,
}));

import { bundleCellAbsenceKind } from "./absence";
import { en, fr } from "./copy";
import { NeedsPlan } from "./needs-plan";
import { bundleCellPlacement } from "./placement";

/** `renderers.status` with a bundle that lacks the cell asked for. */
const kindFor = (part?: unknown) => {
  const placed = bundleCellPlacement(
    {
      isLoading: false,
      error: null,
      data: {
        bundle: { slug: "synap-renderers", setSha256: "a", part },
        defaults: {},
        installed: [],
      },
    },
    "forecast"
  );
  if (placed.state !== "absent") throw new Error(placed.state);
  return bundleCellAbsenceKind(placed.reason);
};

describe("why a bundle cell is absent", () => {
  it("the public part is a plan matter", () => {
    expect(kindFor("public")).toBe("plan");
  });

  it("a full bundle, or a pod that does not say, is older renderers", () => {
    expect(kindFor("full")).toBe("older");
    expect(kindFor(undefined)).toBe("older");
    expect(kindFor("something-else")).toBe("older");
  });
});

describe("the plan note", () => {
  it("gives an admin the door, a member who can add it", () => {
    h.role = "admin";
    const admin = renderToStaticMarkup(<NeedsPlan body="What it draws." />);
    expect(admin).toContain(en["plan.title"]);
    expect(admin).toContain("What it draws.");
    expect(admin).toContain('href="/settings/renderers"');
    expect(admin).not.toContain(en["plan.member"]);

    h.role = "member";
    const member = renderToStaticMarkup(<NeedsPlan body="What it draws." />);
    expect(member).toContain(en["plan.member"]);
    expect(member).not.toContain("href=");
    expect(fr["plan.title"]).toBeTruthy();
  });
});
