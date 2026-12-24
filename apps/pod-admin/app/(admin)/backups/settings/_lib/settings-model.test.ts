/**
 * The Backup settings model (W2a). Rows, each ruling out a wrong outcome:
 *  - turning the database off turns files off in the same save (the door's
 *    FILES_NEED_DATABASE rule), and turning it on leaves files as they were
 *    (rules out "files silently back on");
 *  - the confirm leads with the widest move (rules out "the files sentence
 *    when the whole database stops");
 *  - a pending change survives the sign-in only while it is recent (rules out
 *    "an old click applied days later").
 */
import { describe, expect, it } from "vitest";
import {
  decodePending,
  encodePending,
  leadMove,
  addPlace,
  removePlace,
  setScopeOn,
  type Plan,
} from "./settings-model";

const PLAN: Plan = {
  version: 1,
  enabled: true,
  database: {
    enabled: true,
    everyMinutes: 60,
    destinations: ["offsite"],
    added: [],
  },
  files: { enabled: true, destinations: ["offsite"], added: [] },
  drill: { everyDays: 7 },
};

describe("backup settings model", () => {
  it("database off takes files with it; database on leaves files off", () => {
    const off = setScopeOn(PLAN, "database", false);
    expect(off.database.enabled).toBe(false);
    expect(off.files.enabled).toBe(false);
    const on = setScopeOn(off, "database", true);
    expect(on.database.enabled).toBe(true);
    expect(on.files.enabled).toBe(false);
  });

  it("an added place (d-…) is removed from and added to the scope's `added`", () => {
    const withAdded = {
      ...PLAN,
      database: { ...PLAN.database, added: ["d-00000001"] },
    };
    const r = removePlace(withAdded, "database", "d-00000001");
    expect(r.database.added).toEqual([]);
    expect(r.database.destinations).toEqual(["offsite"]);
    expect(addPlace(r, "files", "d-00000001").files.added).toEqual([
      "d-00000001",
    ]);
  });

  it("removing a place touches only its scope", () => {
    const r = removePlace(PLAN, "files", "offsite");
    expect(r.files.destinations).toEqual([]);
    expect(r.database.destinations).toEqual(["offsite"]);
  });

  it("the confirm leads with the widest move", () => {
    expect(leadMove(["files_off", "database_off"])).toBe("database_off");
    expect(
      leadMove(["files_last_offsite_removed", "database_last_offsite_removed"])
    ).toBe("database_last_offsite_removed");
  });

  it("a pending change is applied on return only within 15 minutes", () => {
    const at = new Date("2026-12-08T12:00:00Z");
    const raw = encodePending(PLAN, at);
    expect(decodePending(raw, new Date("2026-12-08T12:10:00Z"))).toEqual(PLAN);
    expect(decodePending(raw, new Date("2026-12-08T12:20:00Z"))).toBeNull();
    expect(decodePending("{nope", at)).toBeNull();
    expect(decodePending(null, at)).toBeNull();
  });
});
