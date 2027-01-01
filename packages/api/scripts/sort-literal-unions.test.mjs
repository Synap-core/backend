import { describe, expect, it } from "vitest";

import { sortLiteralUnions } from "./sort-literal-unions.mjs";

describe("gen-types: literal unions print in one order", () => {
  it("two orders of the same union print the same", () => {
    const a = 'data: "human" | "agent" | "playbook" | "automation";';
    const b = 'data: "agent" | "human" | "automation" | "playbook";';
    expect(sortLiteralUnions(a)).toBe(sortLiteralUnions(b));
    expect(sortLiteralUnions(a)).toBe(
      'data: "agent" | "automation" | "human" | "playbook";'
    );
  });

  it("keeps a non-literal tail in place", () => {
    expect(sortLiteralUnions('status?: "running" | "error" | undefined;')).toBe(
      'status?: "error" | "running" | undefined;'
    );
    expect(sortLiteralUnions('src: "orchestrator" | "mention" | null;')).toBe(
      'src: "mention" | "orchestrator" | null;'
    );
  });

  it("numbers print by value", () => {
    expect(
      sortLiteralUnions(
        "every: 60 | 1440 | 15 | 360;\nrung: 4 | 3.5 | -1 | null;"
      )
    ).toBe("every: 15 | 60 | 360 | 1440;\nrung: -1 | 3.5 | 4 | null;");
  });

  it("leaves a single literal and non-union text alone", () => {
    const text = 'kind: "only";\nname: string | null;';
    expect(sortLiteralUnions(text)).toBe(text);
  });
});
