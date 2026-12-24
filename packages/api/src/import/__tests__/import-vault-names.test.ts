/**
 * A vault's names: a daily note's date, frontmatter aliases, and file names
 * in two Unicode forms (dogfood audit 9b1fb0bb, 15 Dec 2026).
 */
import { describe, it, expect } from "vitest";
import { obsidianNoteToImportItem } from "../import-adapters.js";
import {
  buildImportProposal,
  dailyNoteDate,
  itemAliases,
  normalizeLinkTargetName,
} from "../import-items.js";

describe("a daily note is about its day", () => {
  it("YYYY-MM-DD in its file name gives it a date", () => {
    const note = obsidianNoteToImportItem("Daily/2024-03-05.md", "Ran 5 km.");
    expect(note.metadata.date).toBe("2024-03-05");
    expect(dailyNoteDate("2024-03-05 Tuesday")).toBe("2024-03-05");
  });
  it("its own frontmatter date wins; a name that is not a day gives none", () => {
    const own = obsidianNoteToImportItem(
      "Daily/2024-03-05.md",
      "---\ndate: 2024-03-06\n---\nLate entry."
    );
    // YAML reads the frontmatter date as a date; it is kept as written.
    expect(own.metadata.date).toEqual(new Date("2024-03-06"));
    expect(dailyNoteDate("2024-02-30")).toBeUndefined();
    expect(dailyNoteDate("20240305")).toBeUndefined();
    expect(dailyNoteDate("Notes 2024-03-05")).toBeUndefined();
    expect(
      obsidianNoteToImportItem("Cours.md", "x").metadata.date
    ).toBeUndefined();
  });
});

describe("names in two Unicode forms are one name", () => {
  it("an NFD file name and an NFC link name compare equal", () => {
    expect(normalizeLinkTargetName("Économie".normalize("NFD"))).toBe(
      normalizeLinkTargetName("Économie")
    );
  });

  it("a [[link]] typed in NFC resolves to a file whose name came in NFD", () => {
    const target = obsidianNoteToImportItem(
      "Économie.md".normalize("NFD"),
      "Le cours."
    );
    const from = obsidianNoteToImportItem("Index.md", "Voir [[Économie]].");
    const proposal = buildImportProposal([target, from]);
    expect(proposal.stats.unresolvedReferences).toBe(0);
    expect(proposal.references[0]!.targetTempId).toBe("t1");
  });
});

describe("frontmatter aliases", () => {
  it("are read as a list or a comma-separated string", () => {
    expect(
      itemAliases({ metadata: { aliases: ["Marie", " M. D. "] } })
    ).toEqual(["Marie", "M. D."]);
    expect(itemAliases({ metadata: { alias: "Marie, MD" } })).toEqual([
      "Marie",
      "MD",
    ]);
    expect(itemAliases({ metadata: {} })).toEqual([]);
  });

  it("a [[link]] written with an alias resolves to the note (one note per file)", () => {
    const marie = obsidianNoteToImportItem(
      "People/Marie Dupont.md",
      "---\naliases: [Marie]\n---\nAbout her."
    );
    const meeting = obsidianNoteToImportItem("Meeting.md", "With [[Marie]].");
    const proposal = buildImportProposal([marie, meeting]);
    expect(proposal.stats.unresolvedReferences).toBe(0);
    expect(proposal.references[0]!.targetTempId).toBe("t1");
  });
});

describe("a note's own leading Date line dates it", () => {
  const date = (content: string) =>
    obsidianNoteToImportItem("Other/Meeting.md", content).metadata.date;

  it("06/09/2023 is read day first, under a heading too", () => {
    expect(date("Date: 06/09/2023\n\n1. Counter strap development  ")).toBe(
      "2023-09-06"
    );
    expect(date("# Sync\n\ndate : 6 September 2023  \n")).toBe("2023-09-06");
    // A part over 12 decides the order by itself.
    expect(date("Date: 09/13/2023")).toBe("2023-09-13");
  });
  it("the frontmatter date wins over the line", () => {
    expect(date("Date: 06/09/2023")).toBe("2023-09-06");
    expect(date("---\ndate: 2024-03-06\n---\nDate: 06/09/2023")).toEqual(
      new Date("2024-03-06")
    );
  });
  it("a line after other text is ignored", () => {
    expect(date("Date: 06/09/2023\nAgenda.")).toBe("2023-09-06");
    expect(date("Agenda.\nDate: 06/09/2023")).toBeUndefined();
  });
  it("a line that is not one real date is ignored", () => {
    expect(date("Date: 28/02/2023")).toBe("2023-02-28");
    expect(date("Date: 31/02/2023")).toBeUndefined();
    expect(date("Date: 13/13/2023")).toBeUndefined();
    expect(date("Date: to be agreed")).toBeUndefined();
    expect(date("Date: 13/09/2023 - 14/09/2023")).toBeUndefined();
  });
});
