/**
 * The one access mark's ink (review W3 round 2): filled bars are neutral at
 * every level; Full wears the danger tone only when an agent or a key holds
 * it (`alarm`), never for a role or a person's Owner or Admin.
 */
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { AccessLevelMark, alarmsOnFull, levelInk } from "./level-mark";

describe("the access mark's ink", () => {
  it("draws Full neutral by default, danger only with alarm", () => {
    expect(levelInk("full")).toBe("text-foreground/80");
    expect(levelInk("full", true)).toBe("text-danger");
    // Alarm never tints a level below Full.
    expect(levelInk("change", true)).toBe("text-foreground/80");
    expect(
      renderToStaticMarkup(<AccessLevelMark level="full" />)
    ).not.toContain("text-danger");
    expect(
      renderToStaticMarkup(<AccessLevelMark level="full" alarm />)
    ).toContain("text-danger");
  });

  it("alarms on Full for an agent or a key, never for a person", () => {
    expect(alarmsOnFull("agent")).toBe(true);
    expect(alarmsOnFull("key")).toBe(true);
    expect(alarmsOnFull("person")).toBe(false);
    expect(alarmsOnFull("computer")).toBe(false);
  });
});
