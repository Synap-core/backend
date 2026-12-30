import { describe, expect, it } from "vitest";
import { auditEventData } from "./audit-event-data.js";

const shown = (
  subjectType: string,
  data: unknown,
  eventType = `${subjectType}.update.completed`
) => auditEventData({ eventType, subjectType, data });

describe("what the audit log shows of an event", () => {
  it("who gave a key its rights stays answerable", () => {
    const grants = [{ permissions: ["entity.read"], workspaceIds: ["s1"] }];
    expect(shown("apiKey", { keyName: "Laptop", grants })).toEqual({
      keyName: "Laptop",
      grants,
    });
    expect(
      shown("workspaceMember", { targetUserId: "u2", newRole: "admin" })
    ).toEqual({ targetUserId: "u2", newRole: "admin" });
  });

  it("nothing of what people write, nor of a subject nobody listed", () => {
    for (const subject of [
      "entity",
      "document",
      "relation",
      "capture",
      "command",
      "external_message",
      "notification",
      "inbox_item",
      "proposals",
      "skill",
      "a_later_subject",
    ])
      expect(shown(subject, { id: "x", name: "Words" }), subject).toEqual({});
  });

  it("a field nobody listed stays out", () => {
    expect(
      shown("api_keys", { keyName: "Laptop", keyHash: "h", later: 1 })
    ).toEqual({ keyName: "Laptop" });
  });

  it("a vault entry: which one, and its name only when it is the pod's", () => {
    const entry = {
      id: "s",
      name: "A name",
      type: "password",
      url: "https://x.test",
      description: "Words",
      encryptedData: "sealed",
      iv: "i",
      authTag: "t",
      vaultRef: "vault://s",
    };
    const pods = { ...entry, isPodWide: true };
    for (const subject of ["secret", "secrets", "vault_secret"]) {
      expect(shown(subject, entry)).toEqual({ id: "s", type: "password" });
      expect(shown(subject, pods)).toEqual({
        id: "s",
        type: "password",
        isPodWide: true,
        name: "A name",
      });
    }
  });

  it("a space's settings by the same list as its page", () => {
    const row = {
      name: "Clients",
      settings: { aiGovernance: { mode: "ask" }, connectorKey: "k" },
    };
    const expected = {
      id: "w",
      name: "Clients",
      settings: { aiGovernance: { mode: "ask" } },
    };
    expect(shown("workspaces", { id: "w", ...row })).toEqual(expected);
    expect(shown("workspaces", { id: "w", workspace: row })).toEqual(expected);
  });

  it("an act with no proof: which act and why", () => {
    expect(
      shown(
        "proposal",
        { proposalId: "p", proposalType: "agent/connect", reason: "keys" },
        "presence.missing"
      )
    ).toEqual({ proposalType: "agent/connect", reason: "keys" });
  });
});
