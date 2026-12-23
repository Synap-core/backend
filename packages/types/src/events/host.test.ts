import { describe, expect, it } from "vitest";

import { checkHostPayload, HOST_EVENT_TYPES } from "./host.js";
import { OBSERVATION_NAMESPACES, validateEventPattern } from "./unified.js";

const HEALTH = {
  host: "devbox",
  healthy: true,
  rootWritable: true,
  diskFreeGb: 42.5,
  maintenance: false,
  periodS: 120,
  graceS: 60,
};

describe("the host event contract", () => {
  it("host is an observation namespace, and every type is under it", () => {
    expect(OBSERVATION_NAMESPACES as readonly string[]).toContain("host");
    for (const t of Object.values(HOST_EVENT_TYPES))
      expect(t.startsWith("host.")).toBe(true);
  });

  it("host.health is a trigger an automation may name", () => {
    expect(() => validateEventPattern("host.health")).not.toThrow();
  });

  it("accepts a full host.health, with or without the optional fields", () => {
    expect(checkHostPayload("host.health", HEALTH)).toEqual({
      contract: true,
      ok: true,
    });
    expect(
      checkHostPayload("host.health", {
        ...HEALTH,
        healthy: false,
        reason: "root read-only",
        load1: 3.2,
        running: 2,
        queued: 4,
      })
    ).toEqual({ contract: true, ok: true });
  });

  it("bounds what arms the silence Wait", () => {
    for (const bad of [
      { periodS: 0 },
      { periodS: 5 },
      { periodS: 10_000_000 },
      { periodS: 120.5 },
      { graceS: -1 },
      { graceS: 10_000_000 },
      { host: "" },
      { host: "   " },
      { host: "x".repeat(201) },
    ]) {
      expect(
        checkHostPayload("host.health", { ...HEALTH, ...bad }),
        JSON.stringify(bad)
      ).toMatchObject({ contract: true, ok: false });
    }
    expect(
      checkHostPayload("host.health", { ...HEALTH, periodS: 10, graceS: 0 })
    ).toEqual({ contract: true, ok: true });
  });

  it("refuses a host.health that lacks what the pod reads", () => {
    const { periodS: _p, ...noPeriod } = HEALTH;
    const res = checkHostPayload("host.health", noPeriod);
    expect(res).toMatchObject({ contract: true, ok: false });
    expect((res as { error: string }).error).toMatch(/periodS/);
    expect(
      checkHostPayload("host.health", { ...HEALTH, healthy: "yes" })
    ).toMatchObject({ contract: true, ok: false });
  });

  it("leaves other types outside the contract", () => {
    expect(checkHostPayload("dev.commit", {})).toEqual({ contract: false });
    expect(checkHostPayload("host.silent.completed", {})).toEqual({
      contract: false,
    });
  });
});
