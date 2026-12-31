import { describe, expect, it } from "vitest";
import { podInviteSentence } from "./pod-invite-words";

describe("what a pod invite gives, before it is sent", () => {
  it("names the open spaces and says closed ones stay closed", () => {
    expect(podInviteSentence(["Studio", "Library"])).toBe(
      "They get into the spaces open to the pod: Studio, Library. Closed spaces stay closed; invite them there one by one."
    );
  });

  it("says so when no space is open", () => {
    expect(podInviteSentence([])).toBe(
      "They join the pod, but get into no space yet: none is open to the pod. Invite them to each space one by one."
    );
  });
});
