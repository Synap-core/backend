import { describe, expect, it } from "vitest";
import {
  ACT_TYPES,
  ACT_TYPE_BY_DOOR,
  IRREVERSIBLE_ACT_TYPES,
  actTypeOfEventKey,
  isIrreversibleActType,
  isIrreversibleWrite,
} from "./index.js";

/**
 * The act-type vocabulary: a closed set of six, four of them irreversible.
 * Exhaustiveness over the governed doors is the engine's tripwire
 * (`governance-policy/src/act-types.tripwire.test.ts`); this file pins the set
 * and the event-key reading.
 */
describe("act types", () => {
  it("is the closed set of six, and exactly four cannot be taken back", () => {
    expect([...ACT_TYPES]).toEqual([
      "create_edit",
      "tidy",
      "delete",
      "send_outside",
      "pay",
      "publish",
    ]);
    expect([...IRREVERSIBLE_ACT_TYPES].sort()).toEqual(
      ["delete", "pay", "publish", "send_outside"].sort()
    );
    for (const t of ACT_TYPES) {
      expect(isIrreversibleActType(t), t).toBe(
        (IRREVERSIBLE_ACT_TYPES as readonly string[]).includes(t)
      );
    }
    expect(isIrreversibleActType(null)).toBe(false);
    expect(isIrreversibleActType(undefined)).toBe(false);
  });

  it("every door's act type is one of the six", () => {
    const values = new Set<string>(Object.values(ACT_TYPE_BY_DOOR));
    for (const v of values) expect(ACT_TYPES as readonly string[]).toContain(v);
    // Non-vacuity: the table classifies the whole door set, not a sample.
    expect(Object.keys(ACT_TYPE_BY_DOOR).length).toBeGreaterThan(150);
  });

  it("reads an event key at its FIRST dot, so a dotted action resolves", () => {
    expect(actTypeOfEventKey("capability.capability.run")).toBe("send_outside");
    expect(actTypeOfEventKey("focus_session.dev.deploy_approval")).toBe(
      "publish"
    );
    expect(actTypeOfEventKey("entity.update")).toBe("create_edit");
  });

  it("reads a plural subject as its singular, as the gate files it", () => {
    expect(actTypeOfEventKey("workspaces.delete")).toBe("delete");
    expect(actTypeOfEventKey("workspaces.archive")).toBe("tidy");
    // An exact key wins over the singular reading.
    expect(actTypeOfEventKey("settings.settings.update")).toBe("create_edit");
  });

  it("an unknown key, a glob or a malformed key has no act type", () => {
    for (const key of ["memory.recall", "entity.*", "*", "entity", "", "."]) {
      expect(actTypeOfEventKey(key), key).toBeNull();
      expect(isIrreversibleWrite(key), key).toBe(false);
    }
  });

  it("trash and archive are tidy; a removal with nothing to restore is delete", () => {
    expect(actTypeOfEventKey("entity.delete")).toBe("tidy");
    expect(actTypeOfEventKey("automation.archive")).toBe("tidy");
    expect(actTypeOfEventKey("relation.delete")).toBe("delete");
    expect(actTypeOfEventKey("entity.merge")).toBe("delete");
    expect(isIrreversibleWrite("entity.delete")).toBe(false);
    expect(isIrreversibleWrite("relation.delete")).toBe(true);
  });

  it("a room that mirrors or points at outside data sends nothing", () => {
    expect(actTypeOfEventKey("channel.create_external")).toBe("create_edit");
    expect(actTypeOfEventKey("channel.bind")).toBe("create_edit");
  });

  it("the sends and the publishes are irreversible", () => {
    for (const key of [
      "webhook.send",
      "channel_message.send",
      "messaging.messaging.external.send",
      "share.create",
      "workspace.configure_public_projection",
    ]) {
      expect(isIrreversibleWrite(key), key).toBe(true);
    }
  });
});
