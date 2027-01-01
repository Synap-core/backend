/**
 * The Renderers tab's trust mark, read from the official row of
 * `marketplace.sources.list` and never guessed: Signed with a verified key,
 * Held when the signature paused installs, Not signed yet only on the exact
 * sentence the pod gives with no trust anchor; any other sentence (report
 * mode, a check that did not verify) shows with no mark. Also the card's
 * failed read: an error with Try again, never a mark.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { officialCatalogStanding } from "@synap-core/types/marketplace-source";

vi.mock("../../../../../lib/trpc", () => ({ trpc: {} }));

import { CatalogTrustBody } from "./catalog-trust-card";
import { catalogTrustView } from "../../../display/renderers/_lib/catalog-trust";
import { en } from "../../../display/renderers/_lib/copy";

type Row = Parameters<typeof catalogTrustView>[0][number];
const official = (over: Partial<Row> = {}): Row => ({
  official: true,
  state: "ok",
  keyFingerprint: null,
  message: null,
  ...over,
});
const third: Row = {
  official: false,
  state: "ok",
  keyFingerprint: "ab".repeat(32),
  message: null,
};

/** What the pod sends with no anchor: the same function, so the same words. */
const UNSIGNED = officialCatalogStanding({
  anchors: false,
  enforce: false,
  allowExpired: false,
  status: null,
  now: new Date(),
}).notice;

describe("catalogTrustView", () => {
  it("omits the part when the pod lists no official row", () => {
    expect(catalogTrustView([])).toBeNull();
    expect(catalogTrustView([third])).toBeNull();
  });

  it("marks Not signed yet only on the pod's no-anchor sentence", () => {
    const v = catalogTrustView([third, official({ message: UNSIGNED })]);
    expect(v?.trust).toBe("unsigned");
    expect(v?.mark).toEqual({ kind: "unknown", label: "trust.unsigned" });
    expect(v?.line).toEqual({ text: UNSIGNED });
  });

  it("marks Signed with the key of the last verified index", () => {
    const v = catalogTrustView([official({ keyFingerprint: "cd".repeat(32) })]);
    expect(v?.trust).toBe("signed");
    expect(v?.mark?.label).toBe("trust.signed");
    expect(v?.line).toMatchObject({ key: "trust.signed.line" });
  });

  it("marks Held when the signature check paused installs", () => {
    for (const state of [
      "expired",
      "invalid",
      "bad_signature",
      "key_changed",
    ] as const) {
      const v = catalogTrustView([official({ state, message: "Paused." })]);
      expect(v?.trust, state).toBe("held");
      expect(v?.mark).toEqual({ kind: "down", label: "trust.held" });
      expect(v?.line).toEqual({ text: "Paused." });
    }
  });

  it("invents no mark for any other sentence (report mode, a failed check)", () => {
    const report =
      "Synap's catalog couldn't be checked. This pod only reports the check for now, so installs still work.";
    const v = catalogTrustView([official({ message: report })]);
    expect(v?.trust).toBeNull();
    expect(v?.mark).toBeNull();
    expect(v?.line).toEqual({ text: report });
    expect(catalogTrustView([official()])?.mark).toBeNull();
  });
});

describe("Signed means verified", () => {
  it("the official source stores no key, so its row's key is the verified one only", () => {
    // marketplace.sources.list sends `source.keyFingerprint ?? (verified ?
    // the verified index's key : null)`; for the official source the first
    // is always null, so a key on its row means the standing verified.
    const sync = readFileSync(
      fileURLToPath(
        new URL(
          "../../../../../../../packages/jobs/src/workers/cp-catalog-sync.ts",
          import.meta.url
        )
      ),
      "utf8"
    );
    const block = sync.match(
      /const official: CatalogSource = \{([\s\S]*?)\n {2}\};/
    )?.[1];
    expect(block).toBeDefined();
    expect(block).toMatch(/keyFingerprint: null,/);
    const router = readFileSync(
      fileURLToPath(
        new URL(
          "../../../../../../../packages/api/src/routers/marketplace.ts",
          import.meta.url
        )
      ),
      "utf8"
    );
    expect(router).toMatch(
      /source\.keyFingerprint \?\?\s*\(view\.signature\?\.standing\.verified/
    );
  });
});

describe("CatalogTrustBody", () => {
  it("shows a failed read as an error with Try again, never a mark", () => {
    const out = renderToStaticMarkup(
      <CatalogTrustBody state={{ kind: "failed", onRetry: () => {} }} />
    );
    expect(out).toContain(en["trust.read.failed"]);
    expect(out).not.toContain(en["trust.unsigned"]);
    expect(out).not.toContain(en["trust.signed"]);
  });

  it("shows the mark and the pod's sentence", () => {
    const view = catalogTrustView([official({ message: UNSIGNED })]);
    if (!view) throw new Error("fixture");
    const out = renderToStaticMarkup(
      <CatalogTrustBody state={{ kind: "ready", view }} />
    );
    expect(out).toContain(en["trust.unsigned"]);
    expect(out).toContain(en["trust.name"]);
  });
});
