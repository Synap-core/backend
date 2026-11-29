/**
 * The holder sentence in the reader's language (Access in pod admin P4): the
 * pod words each viewer's reading through the vocabulary's catalog, so a
 * French reader reads French, and English stays byte-identical.
 * Rules out: an English-only sentence spliced from literals.
 */
import { describe, expect, it } from "vitest";
import {
  resolvePlaceLabel,
  resolvePlacePhrase,
  resolveSpacesLabel,
} from "../vocabulary/index.js";
import {
  resolveHolderAccess,
  type HolderAccessInput,
  type KeyAccessGrant,
} from "./index.js";

const NOW = Date.parse("2026-10-11T12:00:00Z");

function key(
  grants: readonly KeyAccessGrant[],
  extra: Partial<HolderAccessInput> = {}
) {
  return resolveHolderAccess({
    kind: "key",
    name: "k",
    limits: { source: "grants", access: "granted", grants },
    now: NOW,
    ...extra,
  });
}

describe("the holder sentence, per locale", () => {
  it("English with or without a locale: the same words", () => {
    const grants: KeyAccessGrant[] = [
      {
        permissions: ["entity.note.read"],
        workspaceIds: ["s"],
        expiresAt: null,
      },
    ];
    const names = { s: "Sales" };
    const none = key([...grants], { workspaceNames: names });
    const en = key([...grants], { workspaceNames: names, locale: "en" });
    expect(en.sentence).toBe(none.sentence);
    expect(en.sentence).toMatch(/^Reads .* in Sales\.$/);
  });

  it("French: the tiers, the nouns and the place, never an English word", () => {
    const h = key(
      [
        {
          permissions: ["entity.note.read", "entity.note.create"],
          workspaceIds: ["s"],
          expiresAt: null,
        },
      ],
      { workspaceNames: { s: "Ventes" }, locale: "fr" }
    );
    expect(h.sentence).toBe("Voit notes, modifie notes dans Ventes.");
    expect(h.tiers.read).toBe("Notes");
  });

  it("French: full access, nothing yet, ended, never given", () => {
    expect(
      key([{ permissions: ["*"], expiresAt: null }], { locale: "fr" }).sentence
    ).toBe("Accès total, approbation comprise.");
    expect(
      resolveHolderAccess({
        kind: "key",
        name: "k",
        limits: { source: "grants", access: "ungranted", grants: [] },
        locale: "fr",
        now: NOW,
      }).sentence
    ).toBe("Ne peut rien toucher : aucun accès ne lui a été donné.");
    expect(
      key([{ permissions: ["entity.read"], expiresAt: null }], {
        revokedAt: "2026-01-01T00:00:00Z",
        locale: "fr",
      }).sentence
    ).toBe("Ne peut rien toucher : son accès a pris fin");
  });

  it("French: how it acts, and where", () => {
    const h = resolveHolderAccess({
      kind: "agent",
      name: "claude-code",
      limits: { source: "capabilities", capabilities: ["entity.read"] },
      posture: { mode: "ask", workspaceId: ["a", "b"] },
      workspaceNames: { a: "Ventes", b: "Finance" },
      locale: "fr",
      now: NOW,
    });
    expect(h.sentence).toBe(
      "Voit tout. Vous demande d’abord dans Ventes et Finance."
    );
    expect(h.tiers.read).toBe("Tout");
  });
});

describe("place words, per locale", () => {
  it("French headings, phrases and lists", () => {
    expect(resolvePlaceLabel({ kind: "pod" }, undefined, "fr")).toBe(
      "Partout dans votre pod"
    );
    expect(resolvePlacePhrase({ kind: "unbounded" }, undefined, "fr")).toBe(
      "partout où vous avez accès"
    );
    expect(
      resolvePlacePhrase(
        { kind: "spaces", ids: ["a", "b"] },
        { a: "A", b: "B" },
        "fr"
      )
    ).toBe("dans A et B");
    expect(resolveSpacesLabel(["a", "b", "c"], {}, "fr")).toMatch(/^3 /);
  });

  it("English is unchanged by the catalog", () => {
    expect(resolvePlacePhrase({ kind: "pod" }, undefined, "en")).toBe(
      "everywhere in your pod"
    );
    expect(
      resolvePlaceLabel({ kind: "projects", ids: ["p"] }, { p: "Acme" }, "en")
    ).toBe("Project Acme");
    expect(
      resolvePlacePhrase({ kind: "projects", ids: ["p", "q"] }, {}, "en")
    ).toBe("in 2 projects");
    expect(resolvePlacePhrase({ kind: "projects", ids: ["p"] }, {}, "en")).toBe(
      "in a project"
    );
  });
});
