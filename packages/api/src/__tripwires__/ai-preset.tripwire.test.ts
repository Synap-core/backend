/**
 * TRIPWIRE — the "AI — read & propose" preset covers every subject and verb it
 * should, and nothing it must not.
 *
 * The preset lives in `@synap-core/types/grants`, which cannot import the two
 * sources it is built from (a build cycle). This guard DERIVES both here:
 *  - reads = every subject in GRANT_READ_SPECS (the read hook);
 *  - doors = every door in GATE_WRITE_DOORS, folded to the grammar spelling by
 *    `grantRequestKey` (the fold every refusing layer uses).
 * Every door verb is CLASSIFIED by the door's OWN spelling (governance reads
 * `facet/detach` as a write, not a delete, though its grant folds onto
 * `facet.delete`): a destructive verb (DESTRUCTIVE_ACTIONS) or `approve` must
 * be refused, unless its door is in the INSIDE class (a soft delete or an
 * archive the optimistic pod's `@internal` row opens: the row stays, Undo
 * restores it); every other verb — create, update and each gate verb — must be
 * permitted at BOTH refusing layers, the key grant (`grantWriteDenial`, which
 * accepts a folded door's own spelling too: `grantRequestKeys`) and the agent
 * capability rung (`decideAgentPolicy` rung 1), or be listed in
 * AI_PRESET_EXCLUSIONS with a reason (and then be refused at both). A new door
 * fails here until decided.
 *
 * THE INSIDE CLASS (founder, 17 Dec 2026: "the AI does everything inside the
 * pod"; finding af8320f0). The preset holds every door `INTERNAL_CLASS_EVENT_KEYS`
 * names, so the KEY never refuses what the pod's mode would apply: governance
 * decides apply vs ask. The preset cannot be derived from the reach table (a
 * build cycle), so this guard pins them equal, with no exception: a door the
 * AI must not hold is not an inside door (the RBAC `role/*` doors are an
 * admin act, reach `scope`).
 *
 * ALWAYS ASKS (founder decision 2, permission wave 19 Dec 2026). The connect,
 * share and member acts (`AI_PRESET_ALWAYS_ASKS`) are HELD by the preset (an
 * AI asks instead of being refused), and each of their doors carries a floor
 * no rule, mode or pod switch widens (`nonWidenableFloorFor` with every
 * switch on): the person approves every one. `api_key.create` and
 * `vault.read` stay real refusals.
 *
 * NOT COVERED (stated): a write path that does not pass
 * `checkPermissionOrPropose` (posting a channel message) is outside both
 * layers and outside this guard.
 */
import { describe, expect, it } from "vitest";
import {
  DESTRUCTIVE_ACTIONS,
  GATE_WRITE_DOORS,
  INTERNAL_CLASS_EVENT_KEYS,
  decideAgentPolicy,
  grantRequestKey,
  grantRequestKeys,
  nonWidenableFloorFor,
} from "@synap/governance-policy";
import { permits } from "@synap/governance-policy/grants";
import {
  AI_PRESET_ALWAYS_ASKS,
  AI_PRESET_EXCLUSIONS,
  AI_READ_PROPOSE_ROLE_ID,
  GRANT_PRESETS,
  MAX_GRANT_PERMISSIONS,
} from "@synap-core/types/grants";
import { secrets } from "@synap/database/schema";
import { GRANT_READ_SPECS, grantReadClause } from "../access/grant-read.js";
import { grantWriteDenial } from "../utils/grant-write-check.js";

const PRESET = GRANT_PRESETS.find((r) => r.id === AI_READ_PROPOSE_ROLE_ID)!
  .grant.permissions;
const SCOPE = { permissions: PRESET };

const readSubjects = [
  ...new Set([...GRANT_READ_SPECS.values()].map((s) => s.subject)),
];
const doors = Object.keys(GATE_WRITE_DOORS).map((d) => {
  const i = d.indexOf("/");
  const raw = { subject: d.slice(0, i), action: d.slice(i + 1) };
  const key = grantRequestKey(raw.subject, raw.action);
  // The door's own verb (the last request key): `detach`, not the `delete`
  // its grant folds onto.
  const verb = grantRequestKeys(raw.subject, raw.action).at(-1)!.action;
  return { ...raw, key: `${key.subject}.${key.action}`, verb };
});
/** The event keys the optimistic pod's `@internal` row opens. */
const insideKeys = new Set(INTERNAL_CLASS_EVENT_KEYS);
const isInside = (d: { subject: string; action: string }) =>
  insideKeys.has(`${d.subject}.${d.action}`);
const refusedVerb = (verb: string) =>
  DESTRUCTIVE_ACTIONS.includes(verb) || verb === "approve";
/** Refused: a destructive verb or approve, outside the inside class. */
const refusedDoor = (d: { subject: string; action: string; verb: string }) =>
  refusedVerb(d.verb) && !isInside(d);
const grantedDoors = doors.filter((d) => !refusedDoor(d));
const excluded = (key: string) => key in AI_PRESET_EXCLUSIONS;

/** The key grant's answer for a gate door (the gate's own grant rung). */
async function grantAllows(subjectType: string, action: string) {
  const denial = await grantWriteDenial(
    {
      subjectType,
      action,
      data: subjectType === "entity" ? { profileSlug: "note" } : {},
    },
    { scopes: [SCOPE], clientId: null }
  );
  return denial === null;
}

/** The agent capability rung's answer (rung 1 of decideAgentPolicy). */
function capabilityAllows(subjectType: string, action: string) {
  const v = decideAgentPolicy({
    subjectType,
    action,
    agentCapabilities: [...PRESET],
    subjectKind: subjectType === "entity" ? "note" : undefined,
  } as Parameters<typeof decideAgentPolicy>[0]);
  return v.verdict !== "deny";
}

describe("AI preset coverage (derived from the read hook and the write doors)", () => {
  it("scans real sources (non-vacuity)", () => {
    expect(readSubjects.length).toBeGreaterThanOrEqual(25);
    expect(grantedDoors.length).toBeGreaterThanOrEqual(60);
    expect(doors.some((d) => d.key === "view.update_content")).toBe(true);
    expect(PRESET.length).toBeGreaterThan(30);
    expect(PRESET.length).toBeLessThanOrEqual(MAX_GRANT_PERMISSIONS);
  });

  it("reads every read-hook subject, or excludes it with a reason", () => {
    const missing = readSubjects.filter(
      (s) =>
        !excluded(`${s}.read`) &&
        !permits(SCOPE, { subject: s, action: "read" })
    );
    expect(
      missing,
      "Add the subject to AI_READ_SUBJECTS or AI_PRESET_EXCLUSIONS (types/grants/presets.ts)."
    ).toEqual([]);
  });

  it("holds every non-destructive door verb at BOTH layers, or excludes it", async () => {
    const missing: string[] = [];
    for (const { subject, action, key } of grantedDoors) {
      if (excluded(key)) continue;
      if (!(await grantAllows(subject, action)))
        missing.push(`${key} (key grant)`);
      if (!capabilityAllows(subject, action))
        missing.push(`${key} (capability rung)`);
    }
    expect(
      missing,
      "Add the verb to AI_WRITE_SUBJECTS / AI_GATE_VERBS or AI_PRESET_EXCLUSIONS (types/grants/presets.ts)."
    ).toEqual([]);
  });

  it("refuses every exclusion, every delete/archive/merge/purge outside the inside class, and approve", async () => {
    const leaks: string[] = [];
    for (const door of doors) {
      const { subject, action, key } = door;
      if (!refusedDoor(door) && !excluded(key)) continue;
      if (await grantAllows(subject, action)) leaks.push(`${key} (key grant)`);
      if (capabilityAllows(subject, action))
        leaks.push(`${key} (capability rung)`);
    }
    for (const key of Object.keys(AI_PRESET_EXCLUSIONS)) {
      const [subject, action] = key.split(".") as [string, string];
      if (permits(SCOPE, { subject, action })) leaks.push(key);
    }
    expect(leaks).toEqual([]);
  });

  it("rejects a proposal, never approves one", () => {
    expect(permits(SCOPE, { subject: "proposal", action: "reject" })).toBe(
      true
    );
    expect(permits(SCOPE, { subject: "proposal", action: "approve" })).toBe(
      false
    );
  });

  it("every exclusion names a real read subject or door", () => {
    const real = new Set([
      ...readSubjects.map((s) => `${s}.read`),
      ...doors.map((d) => d.key),
    ]);
    expect(
      Object.keys(AI_PRESET_EXCLUSIONS).filter((k) => !real.has(k))
    ).toEqual([]);
  });
});

describe("an agent holding the preset", () => {
  it("can start a session, link, build a view and define a kind", async () => {
    for (const [subject, action] of [
      ["facet", "attach"],
      ["document", "session_narrative_update"],
      ["playbook", "run"],
      ["channel", "create_branch"],
      ["view", "updateContent"],
      ["relationDef", "create"],
      ["focus_session", "create"],
      ["focus_session", "update"],
      ["link", "create"],
      ["view", "create"],
      // synap_define_kind → defineProfile: the kind, then its fields.
      ["profile", "create"],
      ["property_def", "create"],
      ["entity", "create"],
    ] as const) {
      expect(await grantAllows(subject, action), `${subject}.${action}`).toBe(
        true
      );
      expect(capabilityAllows(subject, action), `${subject}.${action}`).toBe(
        true
      );
    }
    // Posting to a channel is not a governed write: no door, no grant check.
    // Reading the room is granted.
    expect(permits(SCOPE, { subject: "channel", action: "read" })).toBe(true);
  });

  it("never runs a flow with the person's authority (founder rule)", async () => {
    // An automation, command or tool runs later as the human, outside this
    // agent's limits. Switching an automation ON is in the inside class
    // (governance decides; one whose flow reaches outside always asks,
    // `automations.ts`), running one now is not.
    for (const [subject, action] of [
      ["automation", "execute"],
      ["command", "execute"],
      ["tool", "create"],
      ["tool", "update"],
    ] as const) {
      expect(await grantAllows(subject, action), `${subject}.${action}`).toBe(
        false
      );
      expect(capabilityAllows(subject, action), `${subject}.${action}`).toBe(
        false
      );
    }
    expect(await grantAllows("automation", "create")).toBe(true);
    expect(await grantAllows("facet", "detach")).toBe(true);
  });

  it("soft-deletes a record, and is refused purge, merge, approve and the vault", async () => {
    // `entities.delete` keeps the row (Undo restores it): inside the class.
    expect(await grantAllows("entity", "delete")).toBe(true);
    expect(capabilityAllows("entity", "delete")).toBe(true);
    for (const action of ["purge", "merge"])
      expect(
        permits(SCOPE, { subject: "entity", qualifier: "note", action }),
        action
      ).toBe(false);
    expect(permits(SCOPE, { subject: "proposal", action: "approve" })).toBe(
      false
    );
    expect(await grantAllows("vault", "grant")).toBe(false);
    expect(capabilityAllows("vault", "grant")).toBe(false);
    // S4: it stores a credential it already holds, and never reads one back.
    expect(await grantAllows("secret", "create")).toBe(true);
    expect(permits(SCOPE, { subject: "vault", action: "read" })).toBe(false);
    // The read hook narrows secrets to nothing (a full `*` grant adds no clause).
    expect(grantReadClause(secrets, SCOPE)).toBeDefined();
    expect(grantReadClause(secrets, { permissions: ["*"] })).toBeUndefined();
  });
});

describe("decision 2: connect, share and member acts are held and always ask", () => {
  /** Every pod switch on: the most a pod can yield. */
  const EVERY_SWITCH = {
    agentDefinesKinds: true,
    agentBuildsStructure: true,
    internal: true,
  } as const;
  const asks = Object.keys(AI_PRESET_ALWAYS_ASKS);
  const askDoors = doors.filter((d) => asks.includes(d.key));

  it("non-vacuity: the connect, share and member doors are all here", () => {
    expect(asks.length).toBeGreaterThanOrEqual(12);
    for (const k of [
      "app.connect",
      "channel.bind",
      "share.create",
      "workspace_member.add",
    ])
      expect(asks, k).toContain(k);
    // Every key names a real door (no decoration), and none is still excluded.
    for (const k of asks) {
      expect(
        doors.some((d) => d.key === k),
        k
      ).toBe(true);
      expect(excluded(k), k).toBe(false);
    }
    expect(askDoors.length).toBeGreaterThanOrEqual(asks.length);
  });

  it("each is held at BOTH layers: an AI asks, it is never refused", async () => {
    const refused: string[] = [];
    for (const { subject, action, key } of askDoors) {
      if (!(await grantAllows(subject, action)))
        refused.push(`${key} (key grant)`);
      if (!capabilityAllows(subject, action))
        refused.push(`${key} (capability rung)`);
    }
    expect(refused).toEqual([]);
  });

  it("each door has a floor no rule, mode or switch widens: always a proposal", () => {
    const widenable = askDoors
      .filter(
        (d) =>
          nonWidenableFloorFor(`${d.subject}.${d.action}`, EVERY_SWITCH) ===
          null
      )
      .map((d) => `${d.subject}/${d.action}`);
    expect(
      widenable,
      "Floor the door in @synap/governance-policy (ADMIN_ACTIONS_LIVE or HUMAN_GATE_EVENT_KEYS) before the preset holds it."
    ).toEqual([]);
  });

  it("keys and secrets stay real refusals", async () => {
    for (const key of ["api_key.create", "vault.read"]) {
      expect(excluded(key), key).toBe(true);
      expect(asks, key).not.toContain(key);
      const [subject, action] = key.split(".") as [string, string];
      expect(permits(SCOPE, { subject, action }), key).toBe(false);
    }
    expect(await grantAllows("apiKey", "create")).toBe(false);
  });
});

describe("the inside class: the key never refuses what the pod's mode applies", () => {
  const inside = INTERNAL_CLASS_EVENT_KEYS.map((key) => {
    const i = key.indexOf(".");
    return { key, subject: key.slice(0, i), action: key.slice(i + 1) };
  });

  it("scans the real class (non-vacuity)", () => {
    expect(inside.length).toBeGreaterThanOrEqual(60);
    const keys = inside.map((d) => d.key);
    for (const k of [
      "entity.delete",
      "workspace.create",
      "automation.activate",
    ])
      expect(keys, k).toContain(k);
  });

  it("holds every door the @internal row opens at BOTH layers", async () => {
    const missing: string[] = [];
    for (const { subject, action, key } of inside) {
      if (!(await grantAllows(subject, action)))
        missing.push(`${key} (key grant)`);
      if (!capabilityAllows(subject, action))
        missing.push(`${key} (capability rung)`);
    }
    expect(
      missing,
      "Add the verb to AI_INSIDE_VERBS (types/grants/presets.ts). A door the AI must not hold is not an inside door: give it its real reach in GATE_DOOR_REACH."
    ).toEqual([]);
  });

  it("the RBAC role doors are an admin act: outside the class, excluded and refused at both layers", async () => {
    for (const key of ["role.create", "role.update"]) {
      expect(insideKeys.has(key), key).toBe(false);
      expect(excluded(key), key).toBe(true);
      const [subject, action] = key.split(".") as [string, string];
      expect(await grantAllows(subject, action), key).toBe(false);
      expect(capabilityAllows(subject, action), key).toBe(false);
    }
  });
});
