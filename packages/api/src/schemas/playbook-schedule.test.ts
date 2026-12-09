/**
 * The retired `schedule` → the `schedule` activator it says, or why none can,
 * and the door's fold of the retired input (or its refusal of one that could
 * never fire).
 */
import { describe, expect, it } from "vitest";
import { foldScheduleInput, scheduleActivatorOf } from "./playbook-schedule.js";

describe("scheduleActivatorOf", () => {
  it("no cron is no schedule", () => {
    expect(scheduleActivatorOf(null, null)).toBeNull();
    expect(scheduleActivatorOf({ enabled: true }, null)).toBeNull();
  });

  it("a subject-less run keeps its mode and its UTC; disabled or paused installs paused", () => {
    expect(
      scheduleActivatorOf(
        { cron: "0 16 * * 5", enabled: false, mode: "appointment" },
        null
      )
    ).toEqual({
      activator: {
        on: "schedule",
        cron: "0 16 * * 5",
        timezone: "UTC",
        mode: "appointment",
        startsPaused: true,
      },
    });
    expect(
      scheduleActivatorOf({ cron: "0 8 * * *", enabled: true }, null, false)
    ).toEqual({
      activator: {
        on: "schedule",
        cron: "0 8 * * *",
        timezone: "UTC",
        mode: "run",
        startsPaused: true,
      },
    });
  });

  it("a kind-bound schedule runs once per thing", () => {
    expect(
      scheduleActivatorOf(
        { cron: "0 8 1 * *", enabled: true },
        "revenue-stream"
      )
    ).toEqual({
      activator: {
        on: "schedule",
        cron: "0 8 1 * *",
        timezone: "UTC",
        mode: "run",
        size: "per_thing",
      },
    });
  });

  it("refuses what no activator can say", () => {
    expect(
      scheduleActivatorOf({ cron: "*/15 * * * *", enabled: true }, null)
    ).toEqual({ error: expect.stringContaining("cron") });
    expect(
      scheduleActivatorOf(
        { cron: "0 8 * * *", enabled: true, mode: "appointment" },
        "deal"
      )
    ).toEqual({ error: expect.stringContaining("appointment") });
  });
});

describe("foldScheduleInput", () => {
  const DECLARED = {
    activators: [{ on: "schedule", cron: "0 8 * * *", mode: "run" }],
  };

  it("appends the activator a new schedule says, keeping the stored subject", () => {
    expect(
      foldScheduleInput(
        { cron: "0 8 * * *", enabled: true },
        { profileSlug: "deal", statusProperty: "deal-status" }
      )
    ).toEqual({
      subjectProfile: {
        profileSlug: "deal",
        statusProperty: "deal-status",
        activators: [
          {
            on: "schedule",
            cron: "0 8 * * *",
            timezone: "UTC",
            mode: "run",
            size: "per_thing",
          },
        ],
      },
    });
  });

  it("no schedule, or the one already declared, leaves the subject as it is", () => {
    expect(foldScheduleInput(null, DECLARED)).toEqual({
      subjectProfile: DECLARED,
    });
    expect(
      foldScheduleInput({ cron: "0 8 * * *", enabled: true }, DECLARED)
    ).toEqual({ subjectProfile: DECLARED });
  });

  it("refuses a second clock, a pause of a declared one, and what cannot fire", () => {
    expect(
      foldScheduleInput({ cron: "0 9 * * *", enabled: true }, DECLARED)
    ).toEqual({ error: expect.stringContaining("activator") });
    expect(
      foldScheduleInput({ cron: "0 8 * * *", enabled: false }, DECLARED)
    ).toEqual({ error: expect.stringContaining("pause its worker") });
    expect(
      foldScheduleInput({ cron: "*/15 * * * *", enabled: true }, null)
    ).toEqual({ error: expect.stringContaining("cron") });
  });
});
