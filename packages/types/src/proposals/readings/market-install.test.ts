import { afterEach, describe, expect, it } from "vitest";
import { describeMarketInstallProposal } from "./market-install.js";
import { proposalHeading } from "./title.js";
import { proposalsT } from "../copy.js";
import { setAmbientCatalogLocale } from "../../i18n/ambient.js";

/**
 * A workspace template's install request reads as the space it makes
 * (report 7aed31fc): it read "Install Tool", then listed raw fields.
 */
const row = {
  targetType: "capability",
  targetId: "market:template:finance",
  targetName: null,
  proposalType: "capability.install",
};
const data = {
  slug: "finance",
  kind: "template",
  version: "1.4.0",
  source: "synap",
  listingSha256: null,
  installReach: "pod",
  params: {},
  name: "Finance",
  description: "Revenue, invoices and cash flow, in one space.",
};

describe("describeMarketInstallProposal", () => {
  it("names the space by the template's catalog name, with its one line", () => {
    expect(describeMarketInstallProposal({ ...row, data })).toEqual({
      title: "Install the Finance space",
      name: "Finance",
      description: "Revenue, invoices and cash flow, in one space.",
    });
  });

  it("a request filed before the pod stamped the name: its slug, humanized", () => {
    const { name: _name, description: _description, ...older } = data;
    expect(describeMarketInstallProposal({ ...row, data: older })).toEqual({
      title: "Install the Finance space",
      name: "Finance",
      description: null,
    });
  });

  it("reads only a template install", () => {
    expect(
      describeMarketInstallProposal({
        ...row,
        data: { ...data, kind: "capability" },
      })
    ).toBeNull();
    expect(
      describeMarketInstallProposal({ proposalType: "capability.run", data })
    ).toBeNull();
    expect(
      describeMarketInstallProposal({ ...row, data: { kind: "template" } })
    ).toBeNull();
    expect(describeMarketInstallProposal({ ...row, data: null })).toBeNull();
  });

  it("French says the space too", () => {
    expect(
      proposalsT("fr")("proposals.reading.install.space", { name: "Finance" })
    ).toBe("Installer l’espace Finance");
  });
});

describe("what approving makes, in both languages", () => {
  const titles = (stamped: Record<string, unknown>, locale: "en" | "fr") => {
    setAmbientCatalogLocale(locale);
    return describeMarketInstallProposal({
      ...row,
      data: { ...data, name: "Music production", ...stamped },
    })!.title;
  };
  afterEach(() => setAmbientCatalogLocale("en"));

  it.each([
    [
      "an extension",
      { addsTo: "Music" },
      "Add Music production to Music",
      "Ajouter Music production à Music",
    ],
    [
      "a suite",
      { suite: true },
      "Install Music production",
      "Installer Music production",
    ],
    [
      "a space, and a request filed before the stamp",
      {},
      "Install the Music production space",
      "Installer l’espace Music production",
    ],
  ])("%s", (_what, stamped, en, fr) => {
    expect(titles(stamped, "en")).toBe(en);
    expect(titles(stamped, "fr")).toBe(fr);
  });
});

describe("the ONE title reader", () => {
  it("titles a template install by its space, never 'Install Tool'", () => {
    const heading = proposalHeading(row, data);
    expect(heading.heading).toBe("Install the Finance space");
    expect(heading.title).toBe("Install the Finance space");
    expect(heading.generic).toBe(false);
  });

  // A package install is a reading of its own since main's room-naming change
  // (`isPackageInstall`, finding bc420849): not `generic`, its kind and name
  // come from the package. It still never says "space" and names the package.
  it("a tool install names the package and never says space", () => {
    const heading = proposalHeading(row, {
      ...data,
      kind: "capability",
      slug: "gmail",
      name: "Gmail",
    });
    expect(heading.generic).toBe(false);
    expect(heading.heading).not.toMatch(/space/);
    // Main names a package by its slug (`proposalSubjectName`): "gmail".
    expect(heading.heading).toMatch(/gmail/i);
  });
});
