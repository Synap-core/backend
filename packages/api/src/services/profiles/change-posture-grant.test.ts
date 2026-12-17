/**
 * Finding f80571bf: a kind's AI posture was filed as `profile.change_scope`,
 * which the AI preset withholds ("Access: changes which spaces see a kind"),
 * so an agent's posture proposal was refused by its key before it could be
 * filed. The posture is its own door now, `profile/change_posture`.
 *
 * Real: the key-grant rung (`grantWriteDenial`) and the agent capability rung
 * (`decideAgentPolicy` rung 1), fed the AI preset's permissions, as the
 * founder's agent keys hold them. Rows that rule out a wrong rule: the posture
 * door passes both rungs; the scope door is still refused at both.
 */
import { describe, expect, it } from "vitest";
import { decideAgentPolicy } from "@synap/governance-policy";
import {
  AI_READ_PROPOSE_ROLE_ID,
  GRANT_PRESETS,
} from "@synap-core/types/grants";
import { grantWriteDenial } from "../../utils/grant-write-check.js";

const PRESET = GRANT_PRESETS.find((r) => r.id === AI_READ_PROPOSE_ROLE_ID)!
  .grant.permissions;

const keyAllows = async (action: string) =>
  (await grantWriteDenial(
    { subjectType: "profile", action, data: {} },
    { scopes: [{ permissions: PRESET }], clientId: null }
  )) === null;

const capabilityAllows = (action: string) =>
  decideAgentPolicy({
    subjectType: "profile",
    action,
    agentCapabilities: [...PRESET],
  } as Parameters<typeof decideAgentPolicy>[0]).verdict !== "deny";

describe("an AI key and a kind's posture", () => {
  it("may propose a posture change (profile/change_posture)", async () => {
    expect(await keyAllows("change_posture")).toBe(true);
    expect(capabilityAllows("change_posture")).toBe(true);
  });

  it("is still refused a scope change (profile/change_scope)", async () => {
    expect(await keyAllows("change_scope")).toBe(false);
    expect(capabilityAllows("change_scope")).toBe(false);
  });

  it("never applies a posture change itself: the door always proposes", () => {
    const v = decideAgentPolicy({
      subjectType: "profile",
      action: "change_posture",
      agentCapabilities: [...PRESET],
    } as Parameters<typeof decideAgentPolicy>[0]);
    expect(v.verdict).toBe("propose");
  });
});
