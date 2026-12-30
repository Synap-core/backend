import { describe, it, expect } from "vitest";
import { workLeft } from "./index.js";

const OPTIONS = [
  { key: "New", category: "open" },
  { key: "Briefed", category: "active" },
  { key: "InReview", category: "active" },
  { key: "Shipped", category: "active" },
  { key: "Done", category: "done" },
  { key: "Dropped", category: "lost" },
];
const STAGES = [
  { key: "brief", name: "Brief", subjectStatus: "Briefed" },
  { key: "review", name: "Review", subjectStatus: "InReview" },
];
const playbook = (activators: unknown[] = []) => ({
  subjectProfile: { profileSlug: "post", activators },
  stages: STAGES,
});
const at = (current: string | null) => ({ current, options: OPTIONS });

describe("workLeft: is there work left for a playbook on a record", () => {
  it("a record in the middle of the stages still has work", () => {
    expect(workLeft(playbook(), at("New"))).toBe(true);
    expect(workLeft(playbook(), at("Briefed"))).toBe(true);
  });

  it("an open record past the last status the stages carry has none", () => {
    expect(workLeft(playbook(), at("Shipped"))).toBe(false);
  });

  it("a finished record has none (done or lost)", () => {
    expect(workLeft(playbook(), at("Done"))).toBe(false);
    expect(workLeft(playbook(), at("Dropped"))).toBe(false);
  });

  it("a playbook whose other start names the finished status fits it", () => {
    expect(
      workLeft(playbook([{ on: "enters_status", status: "Done" }]), at("Done"))
    ).toBe(true);
    expect(
      workLeft(
        playbook([{ on: "enters_status", status: ["Shipped", "Done"] }]),
        at("Shipped")
      )
    ).toBe(true);
  });

  it("no path, or no status, is not judged", () => {
    expect(workLeft(playbook(), null)).toBe(true);
    expect(workLeft(playbook(), at(null))).toBe(true);
  });

  it("a status the path does not know has none; stages that map no status do not judge an open one", () => {
    expect(workLeft(playbook(), at("Ghost"))).toBe(false);
    const unmapped = { subjectProfile: {}, stages: [{ key: "a" }] };
    expect(workLeft(unmapped, at("Shipped"))).toBe(true);
    expect(workLeft(unmapped, at("Done"))).toBe(false);
  });
});
