/**
 * Rule 9: a decision needs a chosen option, a task an action of the note's
 * author; otherwise the record is knowledge. Passages from a real vault run.
 */
import { describe, it, expect } from "vitest";
import { reviewExtractedRecord, sourceText } from "../extracted-records.js";

const SLUGS = new Set(["note", "knowledge", "decision", "task"]);

const NOTE = [
  "## Treasurer",
  "- Bookings need to be paid, so a Treasurer is needed",
  "- Possible solutions: Lantern pays, prepaid token, third party entity",
  "",
  "C'est dans cette optique que nous avons opté pour la création d'un carnet de prêt",
  "",
  "## Web",
  "runtime: bun",
  "for the queue : ?? (try Redis)",
  "",
  "### Needs:",
  "- education for members and for volunteers",
  "- Build a simpler onboarding for new users",
  "",
  "## Mine",
  "- [ ] Renew the domain before March",
  "- Call the accountant about the VAT",
  "",
  // Over ATOMIC_NOTE_MAX_CHARS: a shorter note folds its knowledge records.
  "Filler about memberships, fees and storage, so the note is not atomic. ".repeat(
    10
  ),
].join("\n");

// Each record has a title that names its passage, as the model writes one: a
// short quote sharing no word with its title is refused (rule 7).
const kindOf = (slug: string, excerpt: string, title: string): string => {
  const v = reviewExtractedRecord(
    { slug, title, excerpt },
    sourceText(NOTE),
    SLUGS
  );
  expect(v.keep).toBe(true);
  expect(v.excerpt).toBeDefined();
  return v.slug;
};

describe("rule 9: typing is checked after the AI", () => {
  it("a decision that only lists options is knowledge", () => {
    expect(
      kindOf(
        "decision",
        "- Bookings need to be paid, so a Treasurer is needed\n- Possible solutions: Lantern pays, prepaid token, third party entity",
        "Treasurer solutions"
      )
    ).toBe("knowledge");
    expect(
      kindOf(
        "decision",
        "for the queue : ?? (try Redis)",
        "Redis for the queue"
      )
    ).toBe("knowledge");
  });

  it("a decision with a chosen option stays", () => {
    expect(
      kindOf(
        "decision",
        "C'est dans cette optique que nous avons opté pour la création d'un carnet de prêt",
        "Carnet de prêt"
      )
    ).toBe("decision");
    expect(kindOf("decision", "runtime: bun", "Bun runtime")).toBe("decision");
  });

  it("a task from a needs list is knowledge, imperative or not", () => {
    expect(
      kindOf(
        "task",
        "- education for members and for volunteers",
        "Education for volunteers"
      )
    ).toBe("knowledge");
    expect(
      kindOf(
        "task",
        "Build a simpler onboarding for new users",
        "Simpler onboarding"
      )
    ).toBe("knowledge");
  });

  it("a checkbox or an order to oneself stays a task", () => {
    // Quoted without its checkbox: the note's line says it.
    expect(
      kindOf("task", "Renew the domain before March", "Renew the domain")
    ).toBe("task");
    expect(
      kindOf(
        "task",
        "- Call the accountant about the VAT",
        "Call the accountant"
      )
    ).toBe("task");
  });
});
