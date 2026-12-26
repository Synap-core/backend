import { describe, it, expect } from "vitest";
import { projectInitials } from "./initials.js";

describe("projectInitials", () => {
  it("takes the first letters of the FIRST TWO words", () => {
    expect(projectInitials("Launch The Architech")).toBe("LA");
    expect(projectInitials("  growth   sprint ")).toBe("GS");
  });

  it("takes the first two letters of a single word", () => {
    expect(projectInitials("synap")).toBe("SY");
    expect(projectInitials("X")).toBe("X");
  });

  it("is never empty", () => {
    expect(projectInitials("")).toBe("P");
    expect(projectInitials("   ")).toBe("P");
    expect(projectInitials(null)).toBe("P");
    expect(projectInitials(undefined)).toBe("P");
  });

  it.each([
    ["Sail & harbour", "SH"],
    ["Voile & océan", "VO"],
    ["Voile et océan", "VO"],
    ["Tour du monde", "TM"],
    ["The Kiln", "KI"],
    ["L'atelier", "AT"],
    ["Tom's list", "TL"],
    ["Phare: ouverture", "PO"],
    ["Four / poterie", "FP"],
    ["R&D", "RD"],
    ["Plan A", "PA"],
    ["École", "ÉC"],
  ])("passes over signs and small words: %s is %s", (name, initials) => {
    expect(projectInitials(name)).toBe(initials);
  });

  it("a name of small words only keeps them; one of signs is never empty", () => {
    expect(projectInitials("The")).toBe("TH");
    expect(projectInitials("🎵 !")).toBe("P");
  });
});
