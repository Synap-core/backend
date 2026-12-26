import { expect, it } from "vitest";
import { nameWithKind } from "./index.js";

it("sets the word apart from the name, in both languages", () => {
  expect(nameWithKind("track", "Train twice a week", "en")).toBe(
    "Goal: Train twice a week"
  );
  expect(nameWithKind("track", "Courir", "fr")).toBe("Objectif\u00a0: Courir");
  expect(nameWithKind("workspace", "Voile & océan", "fr")).toBe(
    "Espace\u00a0: Voile & océan"
  );
  expect(nameWithKind("project", "Getting fit", "en")).toBe(
    "Project: Getting fit"
  );
});
