/**
 * "Add to your Library" (`library.create`, founder 29 Dec 2026): a connected
 * app keeps a link in the person's Library only when the person gave it this.
 * Rules out: the permission leaking into a preset, a template, a family level
 * or the AI default (nobody holds it unless they ticked it or hold `*`), and
 * the consent line reading "Create library groups".
 */
import { describe, expect, it } from "vitest";
import { grantSubjectSpec } from "./catalog.js";
import { covers } from "./algebra.js";
import { accessFamily, setFamilyLevel } from "./access-levels.js";
import { permissionLabel } from "./permission-label.js";
import {
  GRANT_PRESETS,
  KEY_TEMPLATES,
  aiDefaultCapabilities,
} from "./presets.js";
import { resolveGrantPermissionSentence } from "../vocabulary/index.js";

const holdsLibraryCreate = (permissions: readonly string[]) =>
  permissions.some((p) => covers(p, "library.create"));

describe("library.create in the catalog", () => {
  it("is offered next to library.read, in that order", () => {
    expect(grantSubjectSpec("library")?.actions).toEqual(["read", "create"]);
  });

  it("is worded as its act, in English and French", () => {
    expect(permissionLabel("library.create")).toBe("Add to your Library");
    expect(permissionLabel("library.read")).toMatch(/^Read /);
    expect(
      resolveGrantPermissionSentence("library.create", { locale: "fr" })
    ).toBe("Ajouter à votre Bibliothèque");
  });
});

describe("nothing grants library.create by accident", () => {
  // Rules out: a preset or template that held the library by bare subject, or
  // a read-everything list that grew a create. Only a `*` (full access) holds it.
  it("only a `*` preset or template holds it", () => {
    const holders = [...GRANT_PRESETS, ...KEY_TEMPLATES].filter((r) =>
      holdsLibraryCreate(r.grant.permissions)
    );
    expect(holders.length).toBeGreaterThan(0);
    for (const r of holders) expect(r.grant.permissions).toContain("*");
  });

  it("the AI default does not hold it", () => {
    expect(holdsLibraryCreate(aiDefaultCapabilities())).toBe(false);
  });

  // Rules out: Content's "edit" level handing it to every key set to edit
  // content (LEVEL_EXCLUDED), while the level still reads the Library.
  it("Content at edit reads the Library but does not add to it", () => {
    const edit = setFamilyLevel(
      { permissions: [] },
      accessFamily("content"),
      "edit"
    );
    expect(edit.permissions).toContain("library.read");
    expect(holdsLibraryCreate(edit.permissions)).toBe(false);
  });
});
