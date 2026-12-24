/**
 * Grouped inputs of the entry tools (`groupedInput`, `wireForGroups`): an
 * entry key's `tools/list` leaves out the advanced inputs of `synap_capture`,
 * `synap_start_session` and `synap_update_session` until it loads their
 * group, and the tool still TAKES them from any key (a profile narrows
 * listing, never what a tool accepts). Driven through the real definitions
 * and the real listing filter (`filterToolsForAccess`), no DB.
 *
 * Negative control: with the `groupedInput` marks removed from
 * `tools/index.ts`, every narrowing assertion here goes red; the "still
 * taken" assertions stay green (they hold with or without the marks).
 *
 * NOT covered here: the unlock reply's extra-inputs block (needs a key row:
 * `unlockToolGroupsForSkill`), and the entry list's total size (the token
 * budget ratchet, `tools/token-budget.test.ts`).
 */
import { describe, expect, it } from "vitest";
import {
  entryToolNames,
  parseToolArgs,
  toolExposure,
  toolInputGroups,
  wireTools,
} from "./define-tool.js";
import { filterToolsForAccess } from "./tool-profiles.js";

const listed = (groups: string[], profile: "entry" | null = "entry") =>
  new Map(
    filterToolsForAccess(wireTools(), { profile, groups }).map((t) => [
      t.name,
      t,
    ])
  );
const props = (t: { inputSchema?: { properties?: object } } | undefined) =>
  Object.keys(t?.inputSchema?.properties ?? {});

describe("grouped inputs of the entry tools", () => {
  it("only entry tools carry them, each an input the tool really takes", () => {
    const full = new Map(wireTools().map((t) => [t.name, t]));
    const grouped = entryToolNames().filter(
      (n) => Object.keys(toolInputGroups(n)).length > 0
    );
    // Non-vacuous: the three big entry tools are grouped.
    expect(grouped).toEqual(
      expect.arrayContaining([
        "synap_capture",
        "synap_start_session",
        "synap_update_session",
      ])
    );
    for (const name of grouped) {
      for (const key of Object.keys(toolInputGroups(name))) {
        expect(props(full.get(name)), `${name}.${key}`).toContain(key);
      }
    }
    // The manifest carries them for the control plane.
    expect(toolExposure().synap_capture!.inputGroups).toMatchObject({
      sessions: "tracks",
      kinds: "build",
      table: "data",
    });
  });

  it("an entry key with nothing unlocked lists the everyday inputs only, and is told where the rest are", () => {
    const tools = listed([]);
    const capture = tools.get("synap_capture");
    expect(props(capture)).toEqual(
      expect.arrayContaining(["text", "entities", "relations"])
    );
    for (const key of ["sessions", "projects", "kinds", "skills", "table"]) {
      expect(props(capture)).not.toContain(key);
    }
    expect(capture!.description).toMatch(/"tools:tracks" \([^)]*sessions/);
    expect(capture!.description).toMatch(/"tools:build" \([^)]*kinds/);
    expect(props(tools.get("synap_start_session"))).toEqual(
      expect.arrayContaining(["goal", "outcomes", "templateId"])
    );
    expect(props(tools.get("synap_start_session"))).not.toContain("launch");
    expect(props(tools.get("synap_update_session"))).toEqual(
      expect.arrayContaining(["outcomes", "completeOutput", "status"])
    );
    expect(props(tools.get("synap_update_session"))).not.toContain(
      "followPlaybookId"
    );
  });

  it("an unlocked group lists its inputs and only those; a key that lists every tool sees them all", () => {
    const tracks = props(listed(["tracks"]).get("synap_capture"));
    expect(tracks).toContain("sessions");
    expect(tracks).not.toContain("kinds");
    const sessions = props(listed(["sessions"]).get("synap_start_session"));
    expect(sessions).toContain("launch");
    const everything = listed([], null);
    expect(props(everything.get("synap_capture"))).toEqual(
      expect.arrayContaining(["sessions", "kinds", "table"])
    );
    expect(everything.get("synap_capture")!.description).not.toMatch(
      /More inputs, listed once/
    );
  });

  it("a grouped input is still TAKEN from a key that never unlocked it", () => {
    const capture = parseToolArgs("synap_capture", {
      sessions: [{ ref: "s1", goal: "Ship it" }],
      kinds: [{ ref: "k1", slug: "grp", displayName: "Grp" }],
    });
    expect(capture.ok).toBe(true);
    const update = parseToolArgs("synap_update_session", {
      sessionId: "00000000-0000-4000-8000-000000000000",
      followPlaybookId: null,
    });
    expect(update.ok).toBe(true);
  });
});
