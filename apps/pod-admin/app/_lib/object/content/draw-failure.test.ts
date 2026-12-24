/**
 * The cause of a failed draw, read from what the client hands: the pod's
 * code and HTTP status when it sent them (nothing invented when it did not),
 * and whether a second try could answer differently.
 */
import { describe, expect, it } from "vitest";
import { looksTransient, readFailure } from "./draw-failure";

const busy = { data: { code: "INTERNAL_SERVER_ERROR", httpStatus: 500 } };
const network = new Error("Failed to fetch");

describe("readFailure", () => {
  it("keeps the step, the pod's code and its HTTP status", () => {
    expect(readFailure("cell", busy)).toEqual({
      step: "cell",
      code: "INTERNAL_SERVER_ERROR",
      httpStatus: 500,
    });
  });

  it("no answer from the pod (the network) is the step alone", () => {
    expect(readFailure("modules", network)).toEqual({ step: "modules" });
    expect(readFailure("resolve", null)).toEqual({ step: "resolve" });
  });

  it("never carries a value that is not what it claims", () => {
    const odd = { data: { code: 42, httpStatus: "500" } };
    expect(readFailure("cell", odd)).toEqual({ step: "cell" });
  });
});

describe("looksTransient", () => {
  it("no answer, a 5xx or a busy pod is transient", () => {
    expect(looksTransient(network)).toBe(true);
    expect(looksTransient({ data: { httpStatus: 502 } })).toBe(true);
    const codes = ["INTERNAL_SERVER_ERROR", "TIMEOUT", "TOO_MANY_REQUESTS"];
    for (const code of codes) {
      expect(looksTransient({ data: { code } })).toBe(true);
    }
  });

  it("a refusal is the same on every try", () => {
    const codes = ["NOT_FOUND", "FORBIDDEN", "UNAUTHORIZED", "BAD_REQUEST"];
    for (const code of codes) {
      expect(looksTransient({ data: { code, httpStatus: 400 } })).toBe(false);
    }
  });
});
