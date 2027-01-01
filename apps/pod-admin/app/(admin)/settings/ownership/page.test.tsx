/**
 * Ownership refuses an admin the proxy knows is not the owner. An owner, also
 * one viewing as an admin, gets the page; so does an admin whose pod role the
 * pod did not say (the page then asks: an owner is never refused on a guess).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ headers: new Headers() }));
vi.mock("next/headers", () => ({ headers: async () => h.headers }));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Error(`REDIRECT ${to}`);
  },
}));
vi.mock("./_lib/owner-card", () => ({ OwnershipView: () => null }));

import Page from "./page";

beforeEach(() => {
  h.headers = new Headers({ "x-pod-console-role": "admin" });
});

describe("/settings/ownership", () => {
  it("refuses an admin who is not the owner", async () => {
    h.headers.set("x-pod-console-pod-role", "admin");
    await expect(Page()).rejects.toThrow("REDIRECT /forbidden?for=owner");
  });

  it("opens for the owner, whatever they view as, and when the role is not known", async () => {
    await expect(Page()).resolves.toBeTruthy();
    h.headers.set("x-pod-console-pod-role", "owner");
    h.headers.set("x-pod-console-view-as", "admin");
    await expect(Page()).resolves.toBeTruthy();
  });
});
