/**
 * The accounts a space waits for: read from what its last apply recorded, each
 * with the add-on whose page takes it, and whether it is there by now. One that
 * could not be checked is never said to be missing, nor to be there.
 */
import { beforeEach, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  installed: new Set<string>(),
  missing: new Set<string>(),
}));
vi.mock("./installed-here.js", () => ({
  capabilityHere: async (key: string, workspaceId: string) =>
    h.installed.has(`${workspaceId}:${key}`) ? { name: "Apify" } : undefined,
}));
vi.mock("./create-from-definition.js", () => ({
  loadCapabilityTemplate: async (key: string) => {
    if (key === "gone") throw new Error("not in the catalog");
    return { key, name: "Apify" };
  },
  wouldWaitForSetup: async (d: { key: string }) => h.missing.has(d.key),
}));

import { waitsForSetup } from "../template-apply/waits-for-setup.js";
import { setupAccounts } from "./pack-needs-setup.js";

const NEED = "Apify API token";
const at = (key: string, workspaceId = "w1") => ({
  key,
  need: NEED,
  workspaceId,
});
beforeEach(() => {
  h.installed.clear();
  h.missing = new Set(["apify"]);
});

it("an add-on and the automation that runs it are one account, with its key", () => {
  const waits = waitsForSetup(
    {
      slug: "crm",
      state: "partial",
      pendingVersion: "h-2",
      needsSetup: [
        "capabilities:apify: Needs setup: Apify API token.",
        "automations:Find people: Waits on apify: Needs setup: Apify API token.",
        "automations:Publish: Waits on nango-google: Needs setup: connect google.",
      ],
    } as never,
    "crm"
  );
  expect(waits?.accounts).toEqual([
    { key: "apify", need: NEED },
    { key: "nango-google", need: "Google" },
  ]);
});

it("missing, then there: its key given, or the add-on installed here", async () => {
  expect(await setupAccounts([at("apify")], "ann")).toEqual([
    { key: "apify", need: NEED, name: "Apify", ready: false },
  ]);
  h.missing.clear();
  expect(await setupAccounts([at("apify")], "ann")).toMatchObject([
    { ready: true },
  ]);
  h.missing.add("apify");
  h.installed.add("w1:apify");
  expect(await setupAccounts([at("apify")], "ann")).toMatchObject([
    { ready: true },
  ]);
});

it("two spaces wait for it: there only when it is there for both", async () => {
  h.installed.add("w1:apify");
  expect(
    await setupAccounts([at("apify", "w1"), at("apify", "w2")], "ann")
  ).toMatchObject([{ key: "apify", ready: false }]);
});

it("not checked is neither", async () => {
  const [account] = await setupAccounts([at("gone")], "ann");
  expect(account).toEqual({ key: "gone", need: NEED, name: "Gone" });
});
