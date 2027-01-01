/**
 * An old link to the tab that held the controls (`?tab=who-draws`) takes an
 * admin to them, in Settings; a member, who cannot open those, and any other
 * address of the page read the page.
 */
import { describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ role: "admin" }));
vi.mock("next/headers", () => ({
  headers: async () => new Headers({ "x-pod-console-role": h.role }),
}));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Error(`REDIRECT ${to}`);
  },
}));
vi.mock("../../display/blocks/renderers/renderers-page", () => ({
  default: () => null,
}));

import Page from "./page";

const open = (query: Record<string, string>) =>
  Page({ searchParams: Promise.resolve(query) });

describe("/building-blocks/renderers", () => {
  it("takes an admin's old who-draws link to the controls", async () => {
    h.role = "admin";
    await expect(open({ tab: "who-draws" })).rejects.toThrow(
      "REDIRECT /settings/renderers?tab=who-draws"
    );
  });

  it("never sends a member to a page they cannot open", async () => {
    h.role = "member";
    await expect(open({ tab: "who-draws" })).resolves.toBeTruthy();
  });

  it("stays the page for everyone otherwise", async () => {
    h.role = "admin";
    await expect(open({})).resolves.toBeTruthy();
  });
});
