import { describe, it, expect } from "vitest";
import { questionForThePerson } from "./asks-the-person.js";

describe("questionForThePerson", () => {
  it("catches a last sentence that asks the person", () => {
    expect(
      questionForThePerson("Draft is in. Do you want the long form?")
    ).toBe("Do you want the long form?");
    expect(
      questionForThePerson("Should I rename this section?")
    ).not.toBeNull();
    expect(
      questionForThePerson("Tu veux garder cette version ?")
    ).not.toBeNull();
    expect(questionForThePerson("Is this ok for you?\n")).not.toBeNull();
  });
  it("leaves statements and questions not for the person alone", () => {
    expect(questionForThePerson("Why does this loop run twice?")).toBeNull();
    expect(
      questionForThePerson("Do you want the long form? I chose short.")
    ).toBeNull();
    expect(questionForThePerson("Fixed the typo in the intro.")).toBeNull();
    expect(questionForThePerson("You?")).toBeNull();
  });
});
