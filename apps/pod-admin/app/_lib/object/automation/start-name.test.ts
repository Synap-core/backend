import { describe, expect, it } from "vitest";
import { createT } from "@synap-core/types/i18n";
import { en, fr } from "./copy";
import {
  isCompiledStart,
  startDisplayName,
  startMark,
  type StartsProcess,
} from "./start-name";

const MACHINE =
  'On schedule (30 16 * * * Europe/Paris), run "Collecter les soirées de Bordeaux".';
const rule = {
  name: MACHINE,
  triggerType: "cron",
  triggerConfig: { expression: "30 16 * * *", timezone: "Europe/Paris" },
};
const start = (role: string): StartsProcess => ({
  playbookId: "pb-1",
  playbookName: "Collecter les soirées de Bordeaux",
  role,
});
const tEn = createT("en", { en, fr });
const tFr = createT("fr", { en, fr });

describe("a compiled start is named by its sentence", () => {
  for (const role of ["activator", "link"]) {
    it(`role ${role}: not the machine text, the process named once`, () => {
      const name = startDisplayName(tEn, rule, start(role));
      expect(name).not.toContain("On schedule (");
      expect(name).toContain("Collecter les soirées de Bordeaux");
      expect(name).toMatch(/16:30|4:30/);
    });
  }

  it("one message per locale: French says vous-form words, no English frame", () => {
    const name = startDisplayName(tFr, rule, start("activator"));
    expect(name).toContain(" : lancer Collecter");
    expect(name).not.toContain(": start ");
  });

  it("a hand-named automation keeps its own name, started process or not", () => {
    expect(startDisplayName(tEn, rule, start("starter"))).toBe(MACHINE);
    expect(startDisplayName(tEn, rule, null)).toBe(MACHINE);
    expect(startDisplayName(tEn, rule, undefined)).toBe(MACHINE);
  });

  it("only activator and link are compiled", () => {
    expect(isCompiledStart(start("starter"))).toBe(false);
    expect(isCompiledStart(null)).toBe(false);
    expect(isCompiledStart(start("link"))).toBe(true);
  });
});

describe("the mark", () => {
  it("every start, hand-written too, is marked with a door to its process", () => {
    for (const role of ["activator", "link", "starter"]) {
      expect(startMark(tEn, start(role))).toEqual({
        label: "Starts Collecter les soirées de Bordeaux",
        processId: "pb-1",
      });
    }
    expect(startMark(tFr, start("starter"))?.label).toBe(
      "Lance Collecter les soirées de Bordeaux"
    );
  });
  it("a plain automation has none", () => {
    expect(startMark(tEn, null)).toBeNull();
    expect(startMark(tEn, undefined)).toBeNull();
  });
});
