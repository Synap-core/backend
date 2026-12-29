import { describe, expect, it } from "vitest";
import {
  AI_GATE_VERBS,
  AI_INSIDE_VERBS,
  AI_INSIDE_VERBS_29_DEC,
  AI_MARKET_VERBS,
  AI_WEB_VERBS,
  AI_PRESET_ALWAYS_ASKS,
  AI_PRESET_EXCLUSIONS,
  AI_PRESET_WIDENINGS,
  AI_READ_PROPOSE_ROLE_ID,
  AI_READ_SUBJECTS,
  AI_READ_SUGGEST_ROLE_ID,
  AGENT_ACCESS_PRESETS,
  DEFAULT_AGENT_ACCESS_PRESET,
  agentAccessPreset,
  agentAccessPresetOf,
  AI_WRITE_SUBJECTS,
  GRANT_PRESETS,
  DEV_LOOP_POSTER_TEMPLATE_ID,
  KEY_AGENT_DOOR,
  KEY_TEMPLATES,
  agentKeyGrantPermissions,
  aiDefaultCapabilities,
  grantPresetByName,
  keyTemplate,
} from "./presets.js";
import { GRANT_SUBJECT_CATALOG } from "./catalog.js";
import { validateGrantDraft } from "./draft.js";
import { isKeyUseId, scopesForKey } from "./key-uses.js";
import { MAX_GRANT_PERMISSIONS } from "./draft.js";
import {
  GRANT_GATE_ACTIONS,
  assertPermissions,
  patternMatches,
  type GrantRequest,
} from "./grammar.js";

const preset = GRANT_PRESETS.find((r) => r.id === AI_READ_PROPOSE_ROLE_ID)!;
const perms = preset.grant.permissions;
const allows = (p: readonly string[], req: GrantRequest) =>
  p.some((x) => patternMatches(x, req));

describe("Normal (the AI preset, called AI — read & propose until 19 Dec 2026)", () => {
  it("is the renamed agent preset, valid and within the per-grant cap", () => {
    expect(preset.name).toBe("Normal");
    // The old name still finds it (a stored label, an older pod's accessName).
    expect(grantPresetByName("AI — read & propose")?.id).toBe(
      AI_READ_PROPOSE_ROLE_ID
    );
    expect(grantPresetByName("Normal")?.id).toBe(AI_READ_PROPOSE_ROLE_ID);
    expect(grantPresetByName("Something new")).toBeUndefined();
    expect(() => assertPermissions(perms)).not.toThrow();
    expect(perms.length).toBeLessThanOrEqual(MAX_GRANT_PERMISSIONS);
    expect(aiDefaultCapabilities()).toEqual([...perms]);
  });

  it("reads every listed subject and creates/updates every listed write subject", () => {
    for (const s of AI_READ_SUBJECTS)
      expect(allows(perms, { subject: s, action: "read" }), s).toBe(true);
    for (const [s, actions] of Object.entries(AI_WRITE_SUBJECTS))
      for (const action of actions)
        expect(
          allows(perms, { subject: s, qualifier: "note", action }),
          `${s}.${action}`
        ).toBe(true);
  });

  it("holds the inside class: soft delete, restore, archive, spaces, activation, rules", () => {
    // Founder, 17 Dec 2026: the AI does everything inside the pod; the pod's
    // mode (governance), never the key, decides whether it asks first.
    for (const [subject, action] of [
      ["entity", "delete"],
      ["entity", "restore"],
      ["automation", "activate"],
      ["automation", "archive"],
      ["playbook", "archive"],
      ["rule", "create"],
      ["rule", "update"],
      ["workspace", "archive"],
      ["workspace", "create"],
    ] as const) {
      expect(
        allows(perms, { subject, qualifier: "note", action }),
        `${subject}.${action}`
      ).toBe(true);
      expect(Object.keys(AI_PRESET_EXCLUSIONS)).not.toContain(
        `${subject}.${action}`
      );
    }
    for (const v of AI_INSIDE_VERBS) expect(perms, v).toContain(v);
  });

  it("never purges, merges or approves, never deletes outside the soft entity delete, never touches an exclusion", () => {
    // The gate verbs it holds: rejecting a proposal (an agent withdraws its own
    // work), a lifecycle status move (reversible; done/lost and humanOnly
    // options floored at the door), and the inside class's restore and
    // archive (the row stays, Undo brings it back).
    const held = (subject: string, action: string) =>
      (subject === "proposal" && action === "reject") ||
      (subject === "entity" &&
        (action === "transition" || action === "restore")) ||
      // A knowledge key's archive folds to `document` on the grant.
      (["automation", "document", "playbook", "workspace"].includes(subject) &&
        action === "archive");
    const subjects = [
      ...AI_READ_SUBJECTS,
      ...Object.keys(AI_WRITE_SUBJECTS),
      "vault",
      "workspace",
      "rule",
    ];
    for (const subject of subjects) {
      expect(allows(perms, { subject, action: "delete" }), subject).toBe(
        // The two soft deletes (`entity.*.delete`, `document.delete`).
        subject === "entity" || subject === "document"
      );
      for (const action of GRANT_GATE_ACTIONS)
        expect(allows(perms, { subject, action }), `${subject}.${action}`).toBe(
          held(subject, action)
        );
    }
    for (const key of Object.keys(AI_PRESET_EXCLUSIONS)) {
      const [subject, action] = key.split(".");
      expect(allows(perms, { subject, action }), key).toBe(false);
    }
  });
});

describe("the permission wave (19 Dec 2026): it asks instead of being refused", () => {
  it("holds the marketplace verbs and every connect, share and member act", () => {
    for (const p of [
      ...AI_MARKET_VERBS,
      ...Object.keys(AI_PRESET_ALWAYS_ASKS),
    ]) {
      const [subject, action] = p.split(".");
      expect(allows(perms, { subject: subject!, action: action! }), p).toBe(
        true
      );
      expect(Object.keys(AI_PRESET_EXCLUSIONS), p).not.toContain(p);
    }
    // Keys and secrets stay refused.
    for (const p of ["api_key.create", "vault.read"]) {
      const [subject, action] = p.split(".");
      expect(allows(perms, { subject: subject!, action: action! }), p).toBe(
        false
      );
    }
  });

  it("the latest widening names exactly what this wave added", () => {
    // 22 Dec 2026 (decision 689e87e9): the personality asks.
    expect(AI_PRESET_WIDENINGS[2]).toEqual([
      "personality.create",
      "personality.update",
    ]);
    expect(AI_PRESET_WIDENINGS[3]).toEqual(["web.search"]);
    // 29 Dec 2026: archive a knowledge key.
    expect(AI_PRESET_WIDENINGS.at(-1)).toEqual(["document.archive"]);
    expect(AI_PRESET_WIDENINGS[0]).toBe(AI_INSIDE_VERBS);
  });

  it("a shipped widening never changes: 19 Dec is main's list, literally", () => {
    // The always-ask acts exactly as origin/main held them on 22 Dec 2026.
    expect(AI_PRESET_WIDENINGS[1]).toEqual([
      ...AI_MARKET_VERBS,
      "app.connect",
      "channel.bind",
      "channel.unbind",
      "channel.create_external",
      "share.create",
      "relation.expose",
      "profile.grant_access",
      "profile.change_scope",
      "project_member.create",
      "workspace_member.add",
      "workspace_member.remove",
      "workspace_member.update_role",
    ]);
    // Every always-ask act came in through one widening, none twice.
    const fromWidenings = AI_PRESET_WIDENINGS.slice(1)
      .flat()
      .filter(
        (p) =>
          !AI_MARKET_VERBS.includes(p) &&
          !AI_WEB_VERBS.includes(p) &&
          !AI_INSIDE_VERBS_29_DEC.includes(p)
      );
    expect([...fromWidenings].sort()).toEqual(
      Object.keys(AI_PRESET_ALWAYS_ASKS).sort()
    );
  });
});

describe("AI — read & propose: the gate verbs", () => {
  it("rejects a proposal, never approves one", () => {
    expect(allows(perms, { subject: "proposal", action: "reject" })).toBe(true);
    expect(allows(perms, { subject: "proposal", action: "approve" })).toBe(
      false
    );
  });
  it("holds each named daily verb, and no exclusion", () => {
    for (const v of AI_GATE_VERBS) {
      const segs = v.split(".");
      const req =
        segs.length === 3
          ? { subject: segs[0], qualifier: "note", action: segs[2] }
          : { subject: segs[0], action: segs[1] };
      expect(allows(perms, req), v).toBe(true);
      expect(Object.keys(AI_PRESET_EXCLUSIONS)).not.toContain(v);
    }
  });
  // Intent actions (decision 2A, 2026-10-28): `run` on a capability is named
  // per intent (`capability.publish_post.run`) and the AI preset holds none —
  // adding it would widen every AI key to run the person's tools.
  it("never runs a tool, by any intent or none", () => {
    for (const qualifier of [null, "publish_post", "send_message"])
      expect(
        allows(perms, { subject: "capability", qualifier, action: "run" }),
        String(qualifier)
      ).toBe(false);
  });
  it("lists sessions once, in the grammar spelling", () => {
    expect(perms.some((p) => p.startsWith("focus_session"))).toBe(false);
    expect(perms).toContain("session.create");
  });
});

describe("agentKeyGrantPermissions — an agent's key grant from its capabilities", () => {
  it("[] / * / *.* stay full access", () => {
    for (const caps of [
      [],
      null,
      undefined,
      ["*"],
      ["*.*"],
      ["entity.read", "*.*"],
    ])
      expect(agentKeyGrantPermissions(caps).permissions).toEqual(["*"]);
  });

  it("keeps the capability patterns and adds every read (reads are never bounded)", () => {
    const { permissions, dropped } = agentKeyGrantPermissions([
      "entity.note.create",
    ]);
    expect(dropped).toEqual([]);
    expect(
      allows(permissions, {
        subject: "entity",
        qualifier: "note",
        action: "create",
      })
    ).toBe(true);
    expect(
      allows(permissions, {
        subject: "entity",
        qualifier: "task",
        action: "create",
      })
    ).toBe(false);
    expect(allows(permissions, { subject: "document", action: "read" })).toBe(
      true
    );
    expect(allows(permissions, { subject: "vault", action: "read" })).toBe(
      false
    );
  });

  it("the preset round-trips as itself", () => {
    expect(agentKeyGrantPermissions(perms).permissions).toEqual([...perms]);
  });

  it("drops a pattern that does not parse — narrower, never wider", () => {
    const { permissions, dropped } = agentKeyGrantPermissions([
      "projectMember.create",
      "shell",
    ]);
    expect(dropped).toEqual(["projectMember.create"]);
    expect(permissions).toContain("shell");
    expect(permissions).not.toContain("*");
  });
});

describe("key templates", () => {
  const get = (id: string) => {
    const t = keyTemplate(id);
    if (!t) throw new Error(`no template ${id}`);
    return t;
  };

  it("are the four built-ins, unique ids, each a valid grant with uses and a lifetime", () => {
    expect(KEY_TEMPLATES.map((t) => t.id)).toEqual([
      "dev-loop-poster",
      "website-or-pod-app",
      "read-only",
      "full-access",
    ]);
    for (const t of KEY_TEMPLATES) {
      expect(validateGrantDraft(t.grant), t.id).toEqual({ ok: true });
      expect(t.uses?.length, t.id).toBeGreaterThan(0);
      expect(t.uses?.every(isKeyUseId), t.id).toBe(true);
      expect(typeof t.grant.expiresInDays, t.id).toBe("number");
    }
  });

  // The CI / devbox observation key (`pod-observations.yml`, `pod-obs.py`):
  // the door checks `hub-protocol.write` then the grant's `event.create`.
  it("Dev loop poster = event.create only, on the Hub API, 90 days", () => {
    const t = get(DEV_LOOP_POSTER_TEMPLATE_ID);
    expect(t.grant).toEqual({
      permissions: ["event.create"],
      expiresInDays: 90,
    });
    expect(
      scopesForKey({ uses: t.uses ?? [], permissions: t.grant.permissions })
    ).toEqual(["hub-protocol.read", "hub-protocol.write"]);
    const p = t.grant.permissions;
    expect(allows(p, { subject: "event", action: "create" })).toBe(true);
    for (const req of [
      { subject: "event", action: "read" },
      { subject: "entity", qualifier: "note", action: "create" },
      { subject: "document", action: "read" },
      { subject: "proposal", action: "approve" },
    ])
      expect(allows(p, req), JSON.stringify(req)).toBe(false);
  });

  it("Website or pod app and Read-only change nothing, so they get no write door", () => {
    for (const id of ["website-or-pod-app", "read-only"]) {
      const t = get(id);
      expect(
        scopesForKey({ uses: t.uses ?? [], permissions: t.grant.permissions }),
        id
      ).not.toEqual(expect.arrayContaining(["hub-protocol.write"]));
      expect(
        allows(t.grant.permissions, {
          subject: "entity",
          qualifier: "note",
          action: "create",
        }),
        id
      ).toBe(false);
    }
    expect(get("website-or-pod-app").grant.permissions).toEqual(
      GRANT_PRESETS.find((r) => r.id === "read-only-site")?.grant.permissions
    );
  });

  it("Read-only reads every catalog subject, the event log included", () => {
    const p = get("read-only").grant.permissions;
    for (const s of GRANT_SUBJECT_CATALOG)
      expect(
        allows(p, { subject: s.subject, qualifier: "note", action: "read" }),
        s.subject
      ).toBe(true);
    expect(allows(p, { subject: "vault", action: "read" })).toBe(false);
  });

  it("Full access is * with the shortest lifetime", () => {
    const t = get("full-access");
    expect(t.grant.permissions).toEqual(["*"]);
    const days = KEY_TEMPLATES.map((x) => x.grant.expiresInDays as number);
    expect(t.grant.expiresInDays).toBe(Math.min(...days));
    expect(t.grant.expiresInDays).toBe(30);
  });

  it("no template is the AI preset: an AI is connected as an agent", () => {
    for (const t of KEY_TEMPLATES) {
      expect(t.id).not.toBe(AI_READ_PROPOSE_ROLE_ID);
      expect(t.grant.permissions).not.toEqual(perms);
    }
    expect(KEY_AGENT_DOOR.id).not.toBe(AI_READ_PROPOSE_ROLE_ID);
    expect(keyTemplate(AI_READ_PROPOSE_ROLE_ID)).toBeUndefined();
  });

  it("the role presets are unchanged (pod-admin indexes them)", () => {
    expect(GRANT_PRESETS.map((r) => r.id)).toEqual([
      "read-only-site",
      AI_READ_PROPOSE_ROLE_ID,
      AI_READ_SUGGEST_ROLE_ID,
      "full-access",
    ]);
    for (const r of GRANT_PRESETS) expect(r.uses, r.id).toBeUndefined();
  });
});

describe("matchGrantRole — the role a list equals, by value", () => {
  it("matches the same permissions stored in any order", async () => {
    const { matchGrantRole, GRANT_PRESETS, AI_READ_PROPOSE_ROLE_ID } =
      await import("./presets.js");
    const standard = GRANT_PRESETS.find(
      (r) => r.id === AI_READ_PROPOSE_ROLE_ID
    )!;
    const reversed = [...standard.grant.permissions].reverse();
    expect(matchGrantRole({ permissions: reversed })?.id).toBe(
      AI_READ_PROPOSE_ROLE_ID
    );
    // CONTROL: one permission fewer is no longer that role.
    expect(matchGrantRole({ permissions: reversed.slice(1) })?.id).not.toBe(
      AI_READ_PROPOSE_ROLE_ID
    );
  });
});

describe("agent access presets (founder, 19 Dec 2026, decision 1)", () => {
  it("are Normal, Ask first and Read & suggest, Normal the default; never Full access", () => {
    expect(AGENT_ACCESS_PRESETS.map((p) => p.id)).toEqual([
      "normal",
      "ask-first",
      "read-suggest",
    ]);
    expect(DEFAULT_AGENT_ACCESS_PRESET).toBe("normal");
    for (const p of AGENT_ACCESS_PRESETS)
      expect(agentAccessPreset(p.id).role.grant.permissions).not.toContain("*");
  });

  it("Ask first is Normal plus the ask-first posture; Read & suggest is narrower and asks", () => {
    expect(agentAccessPreset("normal").posture).toBeNull();
    expect(agentAccessPreset("ask-first").roleId).toBe(AI_READ_PROPOSE_ROLE_ID);
    expect(agentAccessPreset("ask-first").posture).toBe("ask-first");
    const rs = agentAccessPreset("read-suggest");
    expect(rs.roleId).toBe(AI_READ_SUGGEST_ROLE_ID);
    expect(rs.posture).toBe("ask-first");
    const rsPerms = rs.role.grant.permissions;
    expect(() => assertPermissions(rsPerms)).not.toThrow();
    for (const p of rsPerms) expect(perms).toContain(p);
    expect(
      allows(rsPerms, {
        subject: "entity",
        qualifier: "note",
        action: "create",
      })
    ).toBe(true);
    expect(
      allows(rsPerms, {
        subject: "entity",
        qualifier: "note",
        action: "delete",
      })
    ).toBe(false);
    expect(allows(rsPerms, { subject: "playbook", action: "run" })).toBe(false);
    // Built from the same lists as Normal, so every exclusion still holds.
    for (const key of Object.keys(AI_PRESET_EXCLUSIONS)) {
      const [subject, action] = key.split(".");
      expect(allows(rsPerms, { subject: subject!, action: action! }), key).toBe(
        false
      );
    }
  });

  it("reads a grant and posture back as its preset, and none otherwise", () => {
    expect(agentAccessPresetOf(perms, null)).toBe("normal");
    expect(agentAccessPresetOf(perms, "ask-first")).toBe("ask-first");
    expect(agentAccessPresetOf(perms, "create-with-undo")).toBeNull();
    expect(agentAccessPresetOf(["*"], null)).toBeNull();
  });
});

describe("a person's key on Normal (review of #2225)", () => {
  it("withoutAlwaysAsks leaves out exactly the acts that always ask", async () => {
    const { withoutAlwaysAsks } = await import("./presets.js");
    const asks = Object.keys(AI_PRESET_ALWAYS_ASKS);
    const kept = withoutAlwaysAsks(perms);
    expect(kept).toHaveLength(perms.length - asks.length);
    for (const act of asks) expect(kept).not.toContain(act);
    // A wildcard is not an act named exactly: kept.
    expect(withoutAlwaysAsks(["*", "share.*"])).toEqual(["*", "share.*"]);
  });

  it("is still recognised as Normal, so the key reads as its preset", async () => {
    const { matchGrantRole, withoutAlwaysAsks } = await import("./presets.js");
    expect(matchGrantRole({ permissions: withoutAlwaysAsks(perms) })?.id).toBe(
      AI_READ_PROPOSE_ROLE_ID
    );
    // CONTROL: one more act taken away is a custom list.
    expect(
      matchGrantRole({ permissions: withoutAlwaysAsks(perms).slice(1) })
    ).toBeUndefined();
  });

  it("Normal's description no longer says it has no sharing", () => {
    expect(preset.description).not.toMatch(/no keys, sharing/);
    expect(preset.description).toMatch(/asks you before it shares/);
  });
});

describe("Read & suggest holds what always proposes (review of #2216, fx-2225)", () => {
  const rs = () => agentAccessPreset("read-suggest").role.grant.permissions;

  it("holds the marketplace verbs and every act that always asks, so each is a proposal, never a refusal", () => {
    for (const v of [...AI_MARKET_VERBS, ...AI_WEB_VERBS])
      expect(rs(), v).toContain(v);
    for (const act of Object.keys(AI_PRESET_ALWAYS_ASKS))
      expect(rs(), act).toContain(act);
  });

  it("still never deletes, archives or runs", () => {
    expect(rs()).not.toContain("playbook.run");
    expect(rs().some((p) => /\.(delete|archive)$/.test(p))).toBe(false);
  });

  it("a person's own key on Normal (its always-ask acts left out) still reads as Normal", async () => {
    const { withoutAlwaysAsks } = await import("./presets.js");
    const personNormal = withoutAlwaysAsks(
      agentAccessPreset("normal").role.grant.permissions
    );
    expect(agentAccessPresetOf(personNormal, null)).toBe("normal");
    // CONTROL: one more act taken away is custom.
    expect(agentAccessPresetOf(personNormal.slice(1), null)).toBeNull();
  });
});
