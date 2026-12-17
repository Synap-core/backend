import { describe, expect, it } from "vitest";
import { deviceZoneToSend } from "./device-zone";

describe("deviceZoneToSend: the browser's zone fills in only the default", () => {
  it("sends the device's zone while the stored zone is the default UTC", () => {
    expect(
      deviceZoneToSend(
        { timezone: "UTC", timezoneChosen: false },
        "Europe/Paris"
      )
    ).toBe("Europe/Paris");
  });

  it("never overwrites a zone the person chose, UTC included", () => {
    expect(
      deviceZoneToSend(
        { timezone: "UTC", timezoneChosen: true },
        "Europe/Paris"
      )
    ).toBeNull();
    expect(
      deviceZoneToSend(
        { timezone: "America/New_York", timezoneChosen: true },
        "Europe/Paris"
      )
    ).toBeNull();
  });

  it("leaves a zone that is already not the default", () => {
    expect(
      deviceZoneToSend(
        { timezone: "Asia/Tokyo", timezoneChosen: false },
        "Europe/Paris"
      )
    ).toBeNull();
  });

  it("sends nothing before the read answers, or for a default or unknown device zone", () => {
    expect(deviceZoneToSend(undefined, "Europe/Paris")).toBeNull();
    expect(deviceZoneToSend({ timezone: "UTC" }, "UTC")).toBeNull();
    expect(deviceZoneToSend({ timezone: "UTC" }, "Not/AZone")).toBeNull();
    expect(deviceZoneToSend({ timezone: "UTC" }, "+05:00")).toBeNull();
    expect(deviceZoneToSend({ timezone: "UTC" }, "")).toBeNull();
  });
});
