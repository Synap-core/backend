/**
 * `personError`: the pod's own sentence when it is one, never a zod dump, a
 * stack or SQL; otherwise the catalog's "try again".
 */
import { describe, expect, it } from "vitest";
import { personError } from "./person-error";
import { en } from "./copy";

describe("personError", () => {
  it("keeps one short plain sentence from the pod", () => {
    expect(personError(new Error("This key was already revoked."))).toBe(
      "This key was already revoked."
    );
  });

  it.each([
    new Error('[{"code":"invalid_type","path":["name"]}]'),
    new Error("TRPCClientError: at fetch (/app/x.js:12:3)"),
    new Error('insert into "api_keys" SELECT failed'),
    { message: 42 },
    null,
    "a bare string",
  ])("never shows raw text: %j", (err) => {
    expect(personError(err)).toBe(en["error.tryAgain"]);
  });

  it.each([
    "Pod returned 500.",
    "Request failed with status code 502",
    "HTTP 403 Forbidden for this route",
    "Failed to fetch",
    "Cannot read properties of undefined (reading 'id')",
  ])("never shows a status or the runtime's words: %s", (message) => {
    expect(personError(new Error(message))).toBe(en["error.tryAgain"]);
  });

  it("says the caller's sentence when the pod's is not one", () => {
    expect(personError(new Error("Failed to fetch"), "Couldn’t move it.")).toBe(
      "Couldn’t move it."
    );
  });
});
