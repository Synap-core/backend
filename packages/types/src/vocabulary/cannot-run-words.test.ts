import { describe, expect, it } from "vitest";
import {
  CANNOT_RUN_CODES,
  CANNOT_RUN_REASONS,
  cannotRunDoor,
  cannotRunCodesClearedBy,
  cannotRunKind,
  effectiveCannotRunCode,
  heldCannotRunCode,
  heldCannotRunCodeOfReason,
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
        expect(cannotRunDoor(code)).toMatch(/^(pod-admin|cp|session):/);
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

  it("a door clears exactly the codes whose entry names it", () => {
    expect(
      cannotRunCodesClearedBy("pod-admin:settings/review#github-push").sort()
    ).toEqual(
      [
        "GITHUB_PUSH_NOT_GRANTED",
        "GITHUB_REPOS_NOT_GRANTED",
        "GITHUB_REPOS_ONE_OWNER",
      ].sort()
    );
    expect(
      cannotRunCodesClearedBy("pod-admin:code-host/connect").sort()
    ).toEqual(["CODE_HOST_NOT_CONNECTED", "CODE_HOST_NOT_VERIFIED"].sort());
  });

  it("reads the CLI's end reason (synap-cli#206): `<CODE>: <message>`, CODE the cpCode the pod relayed", () => {
    expect(
      heldCannotRunCodeOfReason(
        "GITHUB_MINT_DISABLED: minting is off on the Control Plane"
      )
    ).toBe("GITHUB_MINT_DISABLED");
    expect(
      heldCannotRunCodeOfReason(
        "CODE_HOST_NOT_VERIFIED: confirm the installation is yours"
      )
    ).toBe("CODE_HOST_NOT_VERIFIED");
    expect(
      heldCannotRunCodeOfReason("CODE_HOST_VERIFY_UNAVAILABLE: try later")
    ).toBeNull();
  });

  it("carries the Control Plane's code-host codes (control-plane-api#104)", () => {
    expect(CANNOT_RUN_REASONS.CODE_HOST_NOT_VERIFIED).toMatchObject({
      source: "control-plane",
      kind: "held",
      door: "pod-admin:code-host/connect",
    });
    expect(CANNOT_RUN_REASONS.CODE_HOST_VERIFY_UNAVAILABLE).toMatchObject({
      source: "control-plane",
      kind: "transient",
      door: null,
    });
  });

  it("a GITHUB_MINT_REFUSED with a known cpCode is decided by the cpCode", () => {
    expect(
      effectiveCannotRunCode("GITHUB_MINT_REFUSED", "GITHUB_MINT_DISABLED")
    ).toBe("GITHUB_MINT_DISABLED");
    expect(effectiveCannotRunCode("GITHUB_MINT_REFUSED", "NOPE")).toBe(
      "GITHUB_MINT_REFUSED"
    );
    expect(
      effectiveCannotRunCode("GITHUB_PUSH_NOT_GRANTED", "GITHUB_MINT_DISABLED")
    ).toBe("GITHUB_PUSH_NOT_GRANTED");
    expect(effectiveCannotRunCode("NOPE")).toBeNull();
  });

  it("only a held code is stored; a transient or unknown one never is", () => {
    expect(heldCannotRunCode("GITHUB_PUSH_NOT_GRANTED")).toBe(
      "GITHUB_PUSH_NOT_GRANTED"
    );
    expect(heldCannotRunCode("GITHUB_MINT_REFUSED")).toBeNull();
    expect(
      heldCannotRunCode("GITHUB_MINT_REFUSED", "CODE_HOST_NOT_VERIFIED")
    ).toBe("CODE_HOST_NOT_VERIFIED");
    expect(
      heldCannotRunCode("GITHUB_MINT_REFUSED", "CODE_HOST_VERIFY_UNAVAILABLE")
    ).toBeNull();
    expect(heldCannotRunCode("GITHUB_PASS_RATE_LIMITED")).toBeNull();
    expect(heldCannotRunCode(null)).toBeNull();
    for (const code of CANNOT_RUN_CODES) {
      expect(heldCannotRunCode(code), code).toBe(
        cannotRunKind(code) === "held" ? code : null
      );
    }
  });

  it("reads the held code a run's end reason starts with (`<CODE>: <message>`)", () => {
    expect(
      heldCannotRunCodeOfReason(
        "GITHUB_PUSH_NOT_GRANTED: The person has not allowed agents to push."
      )
    ).toBe("GITHUB_PUSH_NOT_GRANTED");
    expect(heldCannotRunCodeOfReason("  CODE_HOST_NOT_CONNECTED")).toBe(
      "CODE_HOST_NOT_CONNECTED"
    );
    expect(
      heldCannotRunCodeOfReason(
        "GITHUB_MINT_REFUSED, GITHUB_MINT_DISABLED: off"
      )
    ).toBe("GITHUB_MINT_DISABLED");
    expect(
      heldCannotRunCodeOfReason(
        "GITHUB_MINT_REFUSED (CODE_HOST_NOT_VERIFIED): no proof"
      )
    ).toBe("CODE_HOST_NOT_VERIFIED");
    // Transient, unknown, or no code at all: nothing to store.
    expect(
      heldCannotRunCodeOfReason("GITHUB_MINT_FAILED: the CP did not answer")
    ).toBeNull();
    expect(heldCannotRunCodeOfReason("GITHUB_MINT_REFUSED: 503")).toBeNull();
    expect(heldCannotRunCodeOfReason("NOT_A_CODE: words")).toBeNull();
    expect(
      heldCannotRunCodeOfReason("a writable sandbox is needed")
    ).toBeNull();
    expect(
      heldCannotRunCodeOfReason("GITHUB_PUSH_NOT_GRANTED and more words")
    ).toBeNull();
    expect(heldCannotRunCodeOfReason(null)).toBeNull();
    expect(heldCannotRunCodeOfReason("")).toBeNull();
  });
});
