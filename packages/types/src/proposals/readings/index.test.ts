/**
 * `readProposal`: one reading per request type, dispatched by its declared
 * key, each body read from what the pod projects (plan 3.1).
 */
import { describe, expect, it } from "vitest";
import { catalogProblems } from "../../i18n/index.js";
import { proposalsCopy } from "../copy.js";
import {
  PROPOSAL_READINGS,
  READING_KINDS,
  readProposal,
  readingKeyOf,
  type ProposalReadingRow,
  type ReadingKind,
} from "./index.js";

const MOVE = {
  property: "changeStatus",
  from: { key: "ready", label: "Ready", category: "active" },
  to: { key: "merged", label: "Merged", category: "done" },
};

const CAPTURE = { operations: [], graphSource: "capture" };

const SEND = {
  body: "Hi Léa, here is the pilot plan.",
  provider: "whatsapp",
  channelId: "c1",
};
const OUTBOUND = {
  serviceId: "whatsapp",
  name: null,
  host: null,
  account: { label: "Antoine" },
  recipient: { name: "Léa Martin", ref: null },
};
const TOOL_RUN = {
  action: "Create server",
  tool: "Hetzner",
  parameters: [{ key: "name", label: "Name", value: "web-1" }],
};

const PERSONALITY = {
  slug: "release-editor",
  name: "Release editor",
  icon: null,
  description: null,
  instructions: "Write release notes in plain words.",
  skills: [],
  contextRefs: [],
  toolEmphasis: [],
  modelTier: null,
  scope: "person",
};

/** One real-shaped row per reading kind: a new kind must bring its own. */
const FIXTURES: Record<ReadingKind, ProposalReadingRow> = {
  fields: {
    targetType: "entity",
    targetName: "Acme",
    proposalType: "update",
    request: { data: { properties: { city: "Bordeaux" } } },
    review: {
      changes: [
        {
          path: "properties.city",
          label: "City",
          operation: "update",
          before: "Lyon",
          after: "Bordeaux",
        },
      ],
    },
  },
  statusMove: {
    targetType: "entity",
    targetName: "lab/dev-flow-lab#7",
    proposalType: "transition",
    statusMove: MOVE,
    request: { data: { property: "changeStatus", to: "merged" } },
  },
  sessionUpdate: {
    targetType: "focus_session",
    targetName: "Ship the readings",
    proposalType: "update",
    request: {
      data: { currentStage: "pr-opened", completeOutput: "pull-request" },
    },
    sessionStage: { key: "pr-opened", label: "PR opened and gated" },
    sessionOutputs: [{ key: "pull-request", label: "Pull request" }],
  },
  capture: {
    targetType: "entity",
    proposalType: "import.graph",
    data: CAPTURE,
    request: { data: CAPTURE, summary: null },
    review: {
      graph: {
        entities: [
          { ref: "$op0", profileSlug: "decision", title: "A" },
          { ref: "$op1", profileSlug: "decision", title: "B" },
        ],
        relations: [],
      },
    },
  },
  duty: {
    targetType: "agentDuty",
    targetId: "support-desk",
    proposalType: "create",
    data: {
      changeType: "create",
      duty: {
        slug: "support-desk",
        label: "Support desk",
        sentence: "Answers customer questions from your inbox.",
        skills: [],
        writeMode: "ask-first",
        worker: false,
      },
    },
  },
  outbound: {
    targetType: "messaging",
    targetId: "c1",
    proposalType: "messaging.external.send",
    agentActorName: "Sales AI",
    data: SEND,
    review: { outbound: OUTBOUND },
  },
  release: {
    targetType: "document",
    targetId: "00000000-0000-4000-8000-0000000000d1",
    targetName: "Pricing plan",
    proposalType: "release",
    data: {
      changeType: "release",
      release: {
        versionId: "00000000-0000-4000-8000-0000000000e1",
        savedAt: "2026-12-18T10:00:00.000Z",
        label: "Pricing agreed",
      },
    },
  },
  // Many records to delete, as a list row carries it: counts, no records.
  removal: {
    targetType: "entity",
    targetId: "00000000-0000-4000-8000-0000000000b1",
    proposalType: "delete_pack",
    data: {
      changeType: "delete_pack",
      data: {
        schema: "delete_pack/1",
        batchId: "00000000-0000-4000-8000-0000000000b1",
        total: 3,
        kinds: [{ kind: "note", count: 3 }],
      },
    },
  },
  // A runbook kept by name, as the pod's one write of a key files it.
  knowledgeKey: {
    targetType: "knowledgeKey",
    proposalType: "create",
    data: {
      changeType: "create",
      data: { key: "deploy:backend", value: "Run the release script." },
    },
  },
  credentialUpdate: {
    targetType: "capability",
    targetId: "00000000-0000-4000-8000-0000000000c1",
    proposalType: "update_credential",
    data: {
      targetType: "capability",
      changeType: "update_credential",
      data: {
        credentialId: "00000000-0000-4000-8000-0000000000c1",
        name: "Work key",
        needsKey: true,
        changes: {},
      },
    },
  },
  // An agent's personality ask, as the gate files it (decision 689e87e9):
  // the request envelope with the fields nested under `data`.
  personality: {
    targetType: "personality",
    targetId: "00000000-0000-4000-8000-0000000000f1",
    targetName: "Release editor",
    proposalType: "create",
    data: {
      requestId: "00000000-0000-4000-8000-0000000000f2",
      targetType: "personality",
      changeType: "create",
      data: PERSONALITY,
    },
  },
};

/** A kind read under several keys: one real-shaped row per extra key. */
const KEYED: Record<string, ProposalReadingRow> = {
  "knowledgeKey/update": {
    targetType: "knowledgeKey",
    proposalType: "update",
    data: {
      changeType: "update",
      data: {
        key: "deploy:backend",
        value: "Run the release script, then the smoke test.",
        before: "Run the release script.",
      },
    },
  },
  "knowledgeKey/archive": {
    targetType: "knowledgeKey",
    proposalType: "archive",
    data: {
      changeType: "archive",
      data: { key: "deploy:backend", before: "Run the release script." },
    },
  },
  // An edit carries what it held when filed; an archive what it takes away.
  "personality/update": {
    ...FIXTURES.personality,
    proposalType: "update",
    data: {
      requestId: "00000000-0000-4000-8000-0000000000f3",
      targetType: "personality",
      changeType: "update",
      data: {
        id: "00000000-0000-4000-8000-0000000000f1",
        ...PERSONALITY,
        instructions: "Shorter notes.",
        __before: PERSONALITY,
      },
    },
  },
  "personality/archive": {
    ...FIXTURES.personality,
    proposalType: "archive",
    data: {
      requestId: "00000000-0000-4000-8000-0000000000f4",
      targetType: "personality",
      changeType: "archive",
      data: {
        id: "00000000-0000-4000-8000-0000000000f1",
        slug: "release-editor",
        scope: "person",
        name: "Release editor",
        __before: PERSONALITY,
      },
    },
  },
  // A computer's ask that an agent already working on it also wear a role
  // (0530): the role it is given, read as a duty.
  "agent/wear_role": {
    targetType: "agent",
    targetId: "00000000-0000-4000-8000-0000000000a1",
    targetName: "Claude Code on devbox",
    proposalType: "wear_role",
    data: {
      agentUserId: "00000000-0000-4000-8000-0000000000a1",
      role: { slug: "reviewer", label: "Reviewer" },
      duty: {
        label: "Reviewer",
        sentence: "Reads others’ work and says what must change; never ships.",
        skills: [],
        writeMode: "ask-first",
        worker: true,
      },
    },
  },
  "secret/delete": {
    targetType: "secret",
    targetId: "00000000-0000-4000-8000-0000000000d2",
    targetName: "Stripe key",
    proposalType: "delete",
    data: {
      targetType: "secret",
      changeType: "delete",
      data: { id: "00000000-0000-4000-8000-0000000000d2", name: "Stripe key" },
    },
  },
  "connection/delete_account": {
    targetType: "connection",
    targetId: "conn-1",
    targetName: "Gmail",
    proposalType: "delete_account",
    data: {
      targetType: "connection",
      changeType: "delete_account",
      data: { id: "conn-1", name: "Gmail", provider: "google-mail" },
    },
  },
  "capability/add_credential": {
    targetType: "capability",
    proposalType: "add_credential",
    data: {
      data: {
        capabilityId: "00000000-0000-4000-8000-0000000000c2",
        adds: true,
        needsKey: true,
        name: "Work key",
        changes: { label: "Work key" },
      },
    },
  },
  "messaging.external.send": {
    ...FIXTURES.outbound,
    targetType: "channel",
  },
  // A send an automation that asks first planned: read from the stored plan.
  "automation.send": {
    targetType: "webhook",
    targetId: "00000000-0000-4000-8000-0000000000b7",
    proposalType: "automation.send",
    data: {
      targetType: "webhook",
      changeType: "automation.send",
      data: {
        kind: "http",
        step: "webhook",
        method: "POST",
        url: "https://hooks.example.com/in",
        authoredUrl: "https://hooks.example.com/in",
        headers: { Authorization: "vault://secret-1" },
        authoredHeaders: { Authorization: "vault://secret-1" },
        body: "{}",
        automationId: "00000000-0000-4000-8000-0000000000a7",
        runWorkspaceId: null,
      },
    },
    request: {
      data: {
        kind: "http",
        step: "webhook",
        method: "POST",
        url: "https://hooks.example.com/in",
        headers: { Authorization: "vault://secret-1" },
        body: "{}",
      },
    },
  },
  "capability/capability.run": {
    targetType: "capability",
    proposalType: "capability.run",
    data: { skillId: "s1", verbId: "hcloud_create_server", parameters: {} },
    review: {
      toolRun: TOOL_RUN,
      outbound: {
        ...OUTBOUND,
        serviceId: "hetzner",
        account: null,
        recipient: null,
      },
    },
  },
  "capability.run": {
    targetType: "skill",
    proposalType: "capability.run",
    data: { skillId: "s1", verbId: "hcloud_create_server", parameters: {} },
    review: {
      toolRun: TOOL_RUN,
      outbound: {
        ...OUTBOUND,
        serviceId: "hetzner",
        account: null,
        recipient: null,
      },
    },
  },
  "webhook/inbound_source.connect": {
    targetType: "webhook",
    proposalType: "inbound_source.connect",
    data: {
      preview: {
        source: { name: "site-deploys" },
        host: { kind: "vercel", projectName: "landing" },
      },
    },
  },
  // The payloads `gateAgentHandOff` and `gateAgentRemoval` file.
  "focus_session/assign_agent": {
    targetType: "focus_session",
    targetName: "Ship the readings",
    proposalType: "assign_agent",
    request: {
      data: {
        id: "00000000-0000-4000-8000-000000000001",
        sessionName: "Ship the readings",
        addAgentId: "00000000-0000-4000-8000-0000000000a1",
        agentName: "Claude Code on devbox",
      },
    },
  },
  "focus_session/remove_agent": {
    targetType: "focus_session",
    targetName: "Ship the readings",
    proposalType: "remove_agent",
    request: {
      data: {
        id: "00000000-0000-4000-8000-000000000001",
        sessionName: "Ship the readings",
        removeAgentId: "00000000-0000-4000-8000-0000000000a1",
        agentName: "Claude Code on devbox",
      },
    },
  },
  "focus_session/dev.deploy_approval": {
    targetType: "focus_session",
    proposalType: "dev.deploy_approval",
    data: {
      repo: "Synap-core/backend",
      branch: "main",
      commitSha: "0123456789abcdef",
      targetHost: "pod-prod (eve)",
    },
  },
};

/** The same row filed under another of the types read field by field. */
function filedAs(key: string, row: ProposalReadingRow): ProposalReadingRow {
  const [targetType, proposalType] = key.split("/");
  return proposalType === undefined
    ? { ...row, targetType: null, proposalType: key }
    : { ...row, targetType, proposalType };
}

describe("the registry and the readers agree", () => {
  it("every registered key reads its kind on a real-shaped row", () => {
    expect(Object.keys(PROPOSAL_READINGS).length).toBeGreaterThan(0);
    for (const [key, kind] of Object.entries(PROPOSAL_READINGS)) {
      const fixture =
        KEYED[key] ??
        (kind === "fields" ? filedAs(key, FIXTURES.fields) : FIXTURES[kind]);
      expect(readingKeyOf(fixture), kind).toBe(key);
      expect(readProposal(fixture).body.kind, key).toBe(kind);
    }
  });

  it("every reading kind is registered for at least one key", () => {
    const registered = new Set(Object.values(PROPOSAL_READINGS));
    expect(READING_KINDS.filter((k) => !registered.has(k))).toEqual([]);
  });
});

describe("readProposal", () => {
  it("a credential add names the connection", () => {
    const r = readProposal(KEYED["capability/add_credential"]!);
    expect(r.heading.title).toBe('Add the connection "Work key"');
  });

  it("a secret's removal names the secret", () => {
    const r = readProposal(KEYED["secret/delete"]!);
    expect(r.body).toEqual({
      kind: "removal",
      total: 1,
      kinds: [{ kind: "secret", count: 1 }],
    });
    expect(r.heading.title).toBe('Delete "Stripe key"');
  });

  it("an account's removal says it is disconnected, never deleted", () => {
    const r = readProposal(KEYED["connection/delete_account"]!);
    expect(r.body).toMatchObject({ kind: "removal", total: 1 });
    expect(r.heading.title).toBe('Disconnect "Gmail"');
  });

  it("a credential change names the credential and says the key is replaced", () => {
    const r = readProposal(FIXTURES.credentialUpdate);
    expect(r.body.kind).toBe("credentialUpdate");
    expect(r.heading.title).toBe('Replace the key of "Work key"');
  });

  it("a move reads as the move, titled where it goes", () => {
    const r = readProposal(FIXTURES.statusMove);
    expect(r.key).toBe("entity/transition");
    expect(r.body.kind === "statusMove" && r.body.move.to.label).toBe("Merged");
    expect(r.heading.title).toBe('Move "lab/dev-flow-lab#7" to Merged');
  });

  it("a session update reads its step and outputs by the session's names", () => {
    const r = readProposal(FIXTURES.sessionUpdate);
    expect(r.body.kind).toBe("sessionUpdate");
    if (r.body.kind !== "sessionUpdate") return;
    expect(r.body.update.stage).toBe("PR opened and gated");
    expect(r.body.update.completes).toEqual(["Pull request"]);
  });

  it("a malformed session name is no name: the key's words", () => {
    const r = readProposal({
      ...FIXTURES.sessionUpdate,
      sessionStage: { key: "pr-opened" },
      sessionOutputs: [{ label: "x" }, "y"],
    });
    expect(r.body.kind === "sessionUpdate" && r.body.update.stage).toBe(
      "Pr opened"
    );
  });

  it("a capture reads its records and says what it saves", () => {
    const r = readProposal(FIXTURES.capture);
    expect(r.body.kind).toBe("capture");
    expect(r.heading.heading).toBe("Save 2 decisions");
  });

  it("a flat receipt reads under the door it spells dotted", () => {
    const receipt = {
      ...FIXTURES.statusMove,
      proposalType: "entity.transition",
    };
    expect(readingKeyOf(receipt)).toBe("entity/transition");
    expect(readProposal(receipt).body.kind).toBe("statusMove");
    const session = {
      ...FIXTURES.sessionUpdate,
      proposalType: "focus_session.update",
    };
    expect(readProposal(session).body.kind).toBe("sessionUpdate");
  });

  it("a projection that is absent reads generic, never a re-parse of the payload", () => {
    const { statusMove: _move, ...noMove } = FIXTURES.statusMove;
    expect(readProposal(noMove).body.kind).toBe("generic");
    const { review: _review, ...noGraph } = FIXTURES.capture;
    expect(readProposal(noGraph).body.kind).toBe("generic");
  });

  it("an unregistered type reads generic under its own pair", () => {
    const r = readProposal({
      targetType: "skill",
      proposalType: "update",
      targetName: "rules/start-here",
    });
    expect(r.key).toBe("skill/update");
    expect(r.body).toEqual({ kind: "generic" });
    expect(r.heading.heading).not.toBe("");
  });
});

describe("the proposals catalog", () => {
  it("French has every English key, with the same arguments", () => {
    expect(catalogProblems(proposalsCopy)).toEqual([]);
  });
});
