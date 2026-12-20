import { describe, expect, it } from "vitest";
import {
  CANNOT_RUN_CODES,
  CANNOT_RUN_REASONS,
  cannotRunDoor,
  cannotRunKind,
  isCannotRunCode,
  resolveCannotRunLine,
} from "./cannot-run-words.js";

describe("cannot-run vocabulary", () => {
  it("every code has both languages, and French differs from English", () => {
    for (const code of CANNOT_RUN_CODES) {
      const en = resolveCannotRunLine({ code });
      const fr = resolveCannotRunLine({ code, locale: "fr" });
      expect(en.length).toBeGreaterThan(0);
      expect(fr).not.toBe(en);
    }
  });

  it("a held reason names its door; a transient one names none", () => {
    for (const code of CANNOT_RUN_CODES) {
      if (cannotRunKind(code) === "held") {
        expect(cannotRunDoor(code), code).not.toBeNull();
        expect(cannotRunDoor(code)).toMatch(/^(pod-admin|cp):/);
      } else {
        expect(cannotRunDoor(code), code).toBeNull();
      }
    }
  });

  it("a 5xx with no code and a rate limit are transient, never held", () => {
    for (const code of [
      "GITHUB_MINT_REFUSED",
      "GITHUB_MINT_FAILED",
      "GITHUB_PASS_RATE_LIMITED",
    ] as const) {
      expect(CANNOT_RUN_REASONS[code].kind).toBe("transient");
    }
  });

  it("covers the CLI's lifts", () => {
    for (const code of [
      "GITHUB_PUSH_NOT_GRANTED",
      "GITHUB_MINT_DISABLED",
      "GITHUB_PASS_UNSUPPORTED",
      "CODE_HOST_NOT_CONNECTED",
    ]) {
      expect(isCannotRunCode(code), code).toBe(true);
    }
    expect(isCannotRunCode("NOPE")).toBe(false);
  });
});
