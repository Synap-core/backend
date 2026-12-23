/**
 * The same presets on every screen that sets an AI's access (founder, 19 Dec
 * 2026: "one way for EVERY AI"), each offering ONLY what it can store. Each
 * row rules out a wrong outcome:
 *  - an agent's chooser starts from its own live keys, and from nothing it
 *    cannot read (another member's agent: null, never a guessed first
 *    connect);
 *  - a device approval stores a write mode over the grant the terminal
 *    asked for: Normal's grant offers Normal and Ask first, never Read &
 *    suggest (a different grant) or Full access; another access offers none;
 *  - a mode no preset says is custom, never shown as Normal;
 *  - "Allow less" never offers more than Allow, and offers Read & suggest
 *    only when it is narrower.
 */
import { describe, expect, it } from "vitest";
import {
  AI_READ_PROPOSE_ROLE_ID,
  AI_READ_SUGGEST_ROLE_ID,
  ACCESS_AREAS,
  levelAbove,
  type AccessAreaId,
  type AreaLevel,
} from "@synap-core/types/grants";
import { createT } from "@synap-core/types/i18n";
import {
  agentLiveGrants,
  devicePicks,
  isPresetRefusal,
  pickOfWriteMode,
  readSuggestLevels,
  writeModeOfPick,
} from "./agent-access-model";
import { allowLessPresets } from "./allow-less-presets";
import { AGENT_ACCESS_CATALOGS } from "./agent-access-copy";

const NOW = Date.parse("2026-12-20T10:00:00Z");
const AGENT = "agent-1";

describe("an agent's chooser starts from its own live keys", () => {
  const key = (over: Record<string, unknown> = {}) => ({
    holderUserId: AGENT,
    isActive: true,
    revokedAt: null,
    expiresAt: null,
    grants: [{ permissions: ["entity.read"] }],
    ...over,
  });

  it("reads the grants of its live keys only", () => {
    expect(
      agentLiveGrants(
        [
          key(),
          key({ isActive: false, grants: [{ permissions: ["*"] }] }),
          key({ revokedAt: "2026-12-01", grants: [{ permissions: ["*"] }] }),
          key({
            expiresAt: "2026-12-19T00:00:00Z",
            grants: [{ permissions: ["*"] }],
          }),
          key({ holderUserId: "other", grants: [{ permissions: ["*"] }] }),
        ],
        AGENT,
        NOW
      )
    ).toEqual([{ permissions: ["entity.read"] }]);
  });

  it("a live key with no grant is a first connect ([]); no live key at all is null, never a guess", () => {
    expect(agentLiveGrants([key({ grants: [] })], AGENT, NOW)).toEqual([]);
    expect(agentLiveGrants([key({ holderUserId: "x" })], AGENT, NOW)).toBe(
      null
    );
    expect(agentLiveGrants([], AGENT, NOW)).toBe(null);
  });

  it("only a BAD_REQUEST is the older pod's refusal (it falls back to areas)", () => {
    expect(isPresetRefusal({ data: { code: "BAD_REQUEST" } })).toBe(true);
    expect(isPresetRefusal({ data: { code: "FORBIDDEN" } })).toBe(false);
    expect(isPresetRefusal(new Error("down"))).toBe(false);
  });
});

describe("device approval: one chip per row, only what it can store", () => {
  it("Normal's grant offers Normal and Ask first; Read & suggest's offers itself; anything else none", () => {
    expect(devicePicks(AI_READ_PROPOSE_ROLE_ID)).toEqual([
      "normal",
      "ask-first",
    ]);
    expect(devicePicks(AI_READ_SUGGEST_ROLE_ID)).toEqual(["read-suggest"]);
    expect(devicePicks("full-access")).toEqual([]);
    expect(devicePicks(null)).toEqual([]);
  });

  it("each preset is stored as its write mode, and read back from it", () => {
    const picks = devicePicks(AI_READ_PROPOSE_ROLE_ID);
    expect(writeModeOfPick("normal")).toBe("pod-default");
    expect(writeModeOfPick("ask-first")).toBe("ask-first");
    expect(pickOfWriteMode(picks, "pod-default")).toBe("normal");
    expect(pickOfWriteMode(picks, "ask-first")).toBe("ask-first");
    // Create with undo is no preset: custom, never Normal.
    expect(pickOfWriteMode(picks, "create-with-undo")).toBe(null);
  });
});

describe("Allow less: presets as area levels, never more than Allow", () => {
  const t = createT("en", AGENT_ACCESS_CATALOGS);
  const at = (level: AreaLevel) =>
    Object.fromEntries(ACCESS_AREAS.map((a) => [a.id, level])) as Record<
      AccessAreaId,
      AreaLevel
    >;

  it("Read & suggest is capped at what Allow gives, area by area", () => {
    const see = readSuggestLevels(at("see"));
    for (const a of ACCESS_AREAS)
      expect(levelAbove(see[a.id], "see"), a.id).toBe(false);
    const none = readSuggestLevels(at("none"));
    for (const a of ACCESS_AREAS) expect(none[a.id]).toBe("none");
  });

  it("What it asks for first and pre-set; Read & suggest only when narrower; never Ask first", () => {
    const wide = allowLessPresets(t, at("full"), { app: false });
    expect(wide.options.map((o) => o.id)).toEqual(["asks", "read-suggest"]);
    expect(wide.options[0]!.levels).toEqual(at("full"));
    expect(wide.options.map((o) => o.name)).not.toContain("Asks first");
    // Allow already gives no more than Read & suggest: nothing to narrow.
    const narrow = allowLessPresets(t, readSuggestLevels(at("full")), {
      app: false,
    });
    expect(narrow.options.map((o) => o.id)).toEqual(["asks"]);
  });

  it("an app's key is never offered Read & suggest: What it asks for plus Customise, as at consent", () => {
    const app = allowLessPresets(t, at("full"), { app: true });
    expect(app.options.map((o) => o.id)).toEqual(["asks"]);
    expect(app.options.map((o) => o.name)).not.toContain("Read & suggest");
    expect(app.options[0]!.levels).toEqual(at("full"));
  });
});
