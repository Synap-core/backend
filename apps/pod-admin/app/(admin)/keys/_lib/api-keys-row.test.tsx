/**
 * A key's row says who holds it and when it was used, never the key prefix or
 * a raw scope string (those decide nothing a person can read). Rendered with
 * react-dom/server (pod-admin's vitest has no DOM).
 */
import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

vi.mock("../../../../lib/trpc", () => ({ trpc: {} }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({}),
  useSearchParams: () => new URLSearchParams(),
}));
// The row's access mark and the list's other parts read the pod on their own.
vi.mock("../../../_lib/access/access-summary", () => ({
  AccessSummary: () => null,
}));
vi.mock("./key-drawer", () => ({ KeyDrawer: () => null }));
vi.mock("./key-modals", () => ({ RevealKeyModal: () => null }));
vi.mock("../../../_lib/presence/use-sensitive-actions", () => ({
  useRotateKey: () => ({}),
}));

import { KeyRow } from "./api-keys-section";
import type { UnifiedKey } from "./key-model";

const KEY = {
  id: "9b1f0c2a-0000-4000-8000-000000000001",
  keyName: "Nightly sync",
  keyPrefix: "synap_hub_live_ab12",
  scope: ["hub-protocol.read", "hub-protocol.write"],
  isActive: true,
  createdAt: "2026-12-01T10:00:00.000Z",
  lastUsedAt: null,
  expiresAt: null,
} as unknown as UnifiedKey;

describe("KeyRow", () => {
  it("draws neither the key prefix, the id nor a raw scope", () => {
    const html = renderToStaticMarkup(
      <KeyRow apiKey={KEY} category="system" onOpen={() => {}} />
    );
    expect(html).toContain("Nightly sync");
    expect(html).toContain("never used");
    expect(html).not.toContain("synap_hub_live_ab12");
    expect(html).not.toContain("hub-protocol");
    expect(html).not.toContain("9b1f0c");
  });
});
