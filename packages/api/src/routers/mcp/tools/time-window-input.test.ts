/**
 * `synap_get_entities`'s time window: loose on the wire, strict in the handler
 * (`time-window-input.ts`). The listed schema is ONE object with its shape in
 * a description line (read off the real `tools/list` entry), and the parse
 * the handler runs refuses every shape the window does not take, naming it.
 *
 * Negative control: with the nested window schema restored in `tools/index.ts`,
 * the wire test goes red; with the handler reading `args.window` unparsed, the
 * handler no longer refuses an unknown key (its test is the parse below, which
 * the handler is the one caller of: `handlers/read.ts`).
 */
import { describe, expect, it } from "vitest";
import { wireTools } from "../define-tool.js";
import {
  TIME_WINDOW_WIRE_DESCRIPTION,
  parseTimeWindow,
} from "./time-window-input.js";

describe("the time window of synap_get_entities", () => {
  it("is listed as one object whose shape is a description line", () => {
    const tool = wireTools().find((t) => t.name === "synap_get_entities");
    const window = (
      tool?.inputSchema.properties as Record<string, Record<string, unknown>>
    )?.window;
    expect(window).toEqual({
      type: "object",
      description: TIME_WINDOW_WIRE_DESCRIPTION,
    });
    expect(TIME_WINDOW_WIRE_DESCRIPTION).toMatch(/from, to/);
  });

  it("parses the shape it takes", () => {
    expect(
      parseTimeWindow({
        from: "2026-12-01",
        to: "2026-12-08",
        statusCategory: ["open", "done"],
      })
    ).toEqual({
      ok: true,
      window: {
        from: "2026-12-01",
        to: "2026-12-08",
        statusCategory: ["open", "done"],
      },
    });
  });

  it("takes the reader's zone for all-day dates", () => {
    expect(
      parseTimeWindow({
        from: "2026-12-01",
        to: "2026-12-08",
        timeZone: "Europe/Paris",
      })
    ).toEqual({
      ok: true,
      window: {
        from: "2026-12-01",
        to: "2026-12-08",
        timeZone: "Europe/Paris",
      },
    });
  });

  it("refuses every other shape, naming the one it takes", () => {
    for (const bad of [
      { from: "2026-12-01" },
      { from: "2026-12-01", to: "2026-12-08", until: "x" },
      { from: "2026-12-01", to: "2026-12-08", statusCategory: ["late"] },
      "2026-12-01/2026-12-08",
    ]) {
      const out = parseTimeWindow(bad);
      expect(out.ok, JSON.stringify(bad)).toBe(false);
      if (!out.ok) expect(out.error).toMatch(/window must be \{from, to/);
    }
  });
});
