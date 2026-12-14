import { afterEach, describe, it, expect } from "vitest";
import { setAmbientCatalogLocale } from "../i18n/ambient.js";
import {
  IMPORT_CONTENT_STATUSES,
  IMPORT_ITEM_DECISIONS,
  IMPORT_PHASES,
} from "../imports/curate.js";
import {
  IMPORT_STATUS_LABELS,
  resolveImportOriginLabel,
  resolveImportStatusLabel,
} from "./index.js";

describe("resolveImportStatusLabel — one word per import state", () => {
  it("labels every phase, content status and decision of the contract", () => {
    for (const token of [
      ...IMPORT_PHASES,
      ...IMPORT_CONTENT_STATUSES,
      ...IMPORT_ITEM_DECISIONS,
    ]) {
      expect(IMPORT_STATUS_LABELS[token], token).toBeTruthy();
    }
  });

  it("says the words the curate screen shows", () => {
    expect(resolveImportStatusLabel("collecting")).toBe("Collecting");
    expect(resolveImportStatusLabel("curating")).toBe("Curating");
    expect(resolveImportStatusLabel("building")).toBe("Building");
    expect(resolveImportStatusLabel("needs_file")).toBe("Needs the file");
    expect(resolveImportStatusLabel("title_only")).toBe("Title only");
    expect(resolveImportStatusLabel("captions")).toBe("Captions");
    expect(resolveImportStatusLabel("readable")).toBe("Readable");
    expect(resolveImportStatusLabel("later")).toBe("Later");
    expect(resolveImportStatusLabel("exclude")).toBe("Excluded");
  });

  it("says where an item of an import run stands, what needs the person first", () => {
    expect(resolveImportStatusLabel("proposed")).toBe(
      "Waiting for your review"
    );
    expect(resolveImportStatusLabel("waiting")).toBe("Not created yet");
    expect(resolveImportStatusLabel("needs_a_home")).toBe("Needs a home");
    expect(resolveImportStatusLabel("approval_failed")).toBe("Couldn’t apply");
    expect(resolveImportStatusLabel("source_gone")).toBe(
      "No longer in the pod"
    );
  });

  it("names a re-import's rows and a folder's handling", () => {
    expect(resolveImportStatusLabel("not_applied")).toBe("Not applied");
    expect(resolveImportStatusLabel("missing")).toBe("Missing from the source");
    expect(resolveImportStatusLabel("folder-note")).toBe("Folder note");
  });

  it("never leaks a raw token", () => {
    expect(resolveImportStatusLabel("some_new_state")).toBe("Some new state");
    expect(resolveImportStatusLabel(null)).toBe("");
  });
});

describe("resolveImportStatusLabel — in the page's language", () => {
  afterEach(() => setAmbientCatalogLocale("en"));

  it("answers in French when asked, and in the ambient locale with none", () => {
    expect(resolveImportStatusLabel("proposed", "fr")).toBe(
      "Attend votre examen"
    );
    expect(resolveImportStatusLabel("needs_a_home", "fr")).toBe("À ranger");
    setAmbientCatalogLocale("fr");
    expect(resolveImportStatusLabel("created")).toBe("Créé");
    expect(resolveImportStatusLabel("source_gone")).toBe(
      "N’est plus dans le pod"
    );
  });

  it("every English word has a French one", () => {
    for (const token of Object.keys(IMPORT_STATUS_LABELS)) {
      expect(resolveImportStatusLabel(token, "fr"), token).not.toBe(
        IMPORT_STATUS_LABELS[token]
      );
    }
  });

  it("an unknown token humanizes in any locale, never leaks", () => {
    expect(resolveImportStatusLabel("some_new_state", "fr")).toBe(
      "Some new state"
    );
  });
});

describe("resolveImportOriginLabel — where an import started", () => {
  it("names the device, never the client token", () => {
    expect(resolveImportOriginLabel("relay")).toBe("your phone");
    expect(resolveImportOriginLabel("browser")).toBe("your computer");
    expect(resolveImportOriginLabel("")).toBe("");
  });
});
