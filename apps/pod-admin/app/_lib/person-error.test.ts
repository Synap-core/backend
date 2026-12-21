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
});
