import { describe, expect, it } from "vitest";
import { couldNotLoad, loadFailure, notFound } from "./load-failure";

const err = (code: string) => ({ data: { code } });

describe("loadFailure", () => {
  it("speaks in the registry noun, lowercased", () => {
    expect(loadFailure(err("NOT_FOUND"), "Rule")?.title).toBe(
      "This rule couldn’t be found"
    );
    expect(loadFailure(err("FORBIDDEN"), "Session")?.chip).toBe("No access");
    expect(loadFailure(err("BOOM"), "View")?.chip).toBe("Couldn’t load");
  });

  it("is null without an error", () => {
    expect(loadFailure(null, "Entity")).toBeNull();
  });

  it("never sends the reader to another app", () => {
    for (const code of ["NOT_FOUND", "FORBIDDEN", "INTERNAL_SERVER_ERROR"]) {
      const message = loadFailure(err(code), "Rule")?.message;
      expect(message).toBeTruthy();
      expect(message).not.toMatch(/Synap app|in the app/);
    }
    expect(notFound("Computer").message).not.toMatch(/Synap app|in the app/);
    expect(couldNotLoad("Rule").message).toBe(
      "Something went wrong while loading this rule. Try again."
    );
  });

  it("takes a page's own not-found and no-access sentences, keeping titles and chips", () => {
    const wording = {
      notFound: "Every app still connected is on the Apps list.",
      forbidden: "An app's page is for pod admins.",
    };
    expect(loadFailure(err("NOT_FOUND"), "App", wording)).toEqual({
      title: "This app couldn’t be found",
      message: wording.notFound,
      chip: "Not found",
    });
    expect(loadFailure(err("FORBIDDEN"), "App", wording)?.message).toBe(
      wording.forbidden
    );
    expect(loadFailure(err("UNAUTHORIZED"), "App", wording)?.chip).toBe(
      "Sign in required"
    );
  });
});
