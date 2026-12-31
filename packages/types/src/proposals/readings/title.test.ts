import { afterEach, describe, expect, it } from "vitest";
import { buildObjectActionTitle } from "../../vocabulary/index.js";
import { setAmbientCatalogLocale } from "../../i18n/ambient.js";
import { proposalHeading } from "./title.js";

/** The row `requestAccess` files (`services/app-connect.ts`). */
const appConnectRow = {
  targetType: "app",
  targetName: null,
  proposalType: "connect",
};
const payload = {
  appId: "11111111-aaaa-4bbb-8ccc-111111111111",
  publicId: "app_d2f2",
  name: "synap.live",
  requests: [
    {
      permission: "entity.person.create",
      workspaceId: "ws-1",
      workspaceName: "Sales",
    },
    {
      permission: "entity.note.read",
      workspaceId: "ws-2",
      workspaceName: "Finance",
    },
  ],
};

describe("the review page heading", () => {
  it("a goal's request that moves it or opens a sub-project says so, in the pod's words for this reader", () => {
    const row = (summary: string | null) => ({
      targetType: "track",
      targetName: "Ship it",
      proposalType: "update",
      request: { summary },
    });
    const asked = 'Move "Ship it" from Synap to a project you cannot see';
    const read = proposalHeading(row(asked), {
      name: "Ship it",
      movesTo: "Moves this goal to a project you cannot see.",
    });
    expect(read).toMatchObject({
      heading: asked,
      title: asked,
      generic: false,
    });
    const opens = 'Start "Ship it" and open the sub-project "Synap: page"';
    expect(
      proposalHeading(
        { ...row(opens), proposalType: "create" },
        { name: "Ship it", subProject: "Opens the sub-project." }
      ).title
    ).toBe(opens);
    // Any other update of a goal keeps the generic title.
    expect(
      proposalHeading(row("anything"), { name: "Ship it", direction: "x" })
        .title
    ).toBe('Update "Ship it"');
  });

  it("a tool run reads as its action and its tool, never 'Run Tool'", () => {
    const row = {
      targetType: "capability",
      targetName: null,
      proposalType: "capability.run",
      review: {
        toolRun: {
          action: "Create server",
          tool: "Hetzner cloud",
          parameters: [],
        },
      },
    };
    expect(proposalHeading(row, {}).heading).toBe(
      "Create server · Hetzner cloud"
    );
    expect(
      proposalHeading(
        {
          ...row,
          review: { toolRun: { action: "Create server", parameters: [] } },
        },
        {}
      ).heading
    ).toBe("Create server");
  });

  it("a board change names its shapes and its board, not 'Update shapes Whiteboard'", () => {
    const row = {
      targetType: "whiteboard",
      targetName: "Roadmap",
      proposalType: "update_shapes",
    };
    expect(proposalHeading(row, {}).heading).toBe(
      'Update shapes in Whiteboard "Roadmap"'
    );
    expect(
      proposalHeading({ ...row, proposalType: "delete_shapes" }, {}).heading
    ).toBe('Delete shapes in Whiteboard "Roadmap"');
  });

  it("an app/connect request reads '<app> asks for access', one line per space", () => {
    const h = proposalHeading(appConnectRow, payload);
    expect(h.heading).toBe("synap.live asks for access");
    expect(h.heading).not.toMatch(/Connect/);
    expect(h.appConnect?.lines.map((l) => l.text)).toEqual([
      "Create People · Sales",
      "Read Notes · Finance",
    ]);
  });

  it("an unreadable request falls back to the generic verb + noun, never a half-read sentence", () => {
    const h = proposalHeading(appConnectRow, { name: "x" });
    expect(h.appConnect).toBeNull();
    expect(h.heading).not.toBe("");
  });

  it("any other proposal keeps its imperative verb + noun", () => {
    const h = proposalHeading(
      { targetType: "workspace", targetName: "Sales", proposalType: "create" },
      {}
    );
    expect(h.appConnect).toBeNull();
    expect(h.heading).toMatch(/^Create/);
  });

  it("an agent's held-writes pack names the agent, never 'Held writes Agent'", () => {
    const row = {
      targetType: "agent",
      targetName: null,
      proposalType: "held_writes",
      agentActorName: "Claude-code",
    };
    const pack = { day: "2026-10-27", agentUserId: "a1", deferredWrites: [] };
    const h = proposalHeading(row, pack);
    expect(h.heading).toBe(
      "Writes held for review: Claude-code, 2026-10-27, 0 items"
    );
    expect(h.heading).not.toMatch(/Held writes|Agent/);
    // No name the pod resolved: still never the raw token or "Agent".
    expect(
      proposalHeading({ ...row, agentActorName: null }, pack).heading
    ).toBe("Writes held for review: 2026-10-27, 0 items");
    expect(proposalHeading({ ...row, agentActorName: null }, {}).heading).toBe(
      "Writes held for review"
    );
  });

  it("a deploy approval names the step, commit and repo, never 'Approve deploy Session'", () => {
    const row = {
      targetType: "focus_session",
      targetName: "Ship the publish gate",
      proposalType: "dev.deploy_approval",
    };
    const data = {
      sessionId: "63bc4338-0000-4000-8000-000000000000",
      repo: "Synap-core/control-plane-api",
      branch: "main",
      commitSha: "a524c103d1e2f3a4b5c6",
      gateReport: { passed: true },
      targetHost: "control-plane-api main",
      deployCommand: "git push origin a524c103:main",
      step: "push",
    };
    const h = proposalHeading(row, data);
    expect(h.heading).toBe(
      "Push a524c103 to main in Synap-core/control-plane-api"
    );
    expect(h.heading).not.toMatch(/Session|Deploy/);
    // A payload that cannot say what ships keeps the generic title.
    expect(proposalHeading(row, {}).heading).toBe(
      buildObjectActionTitle({
        action: "dev.deploy_approval",
        objectKind: "focus_session",
        objectName: "Ship the publish gate",
      })
    );
  });

  it("a ship verb names its act, before the tool run's '<action> · <tool>' (decision 4d6d7922)", () => {
    const row = {
      targetType: "capability",
      targetName: null,
      proposalType: "capability.run",
      review: {
        toolRun: { action: "Github merge pr", tool: "GitHub", parameters: [] },
      },
    };
    const data = {
      verbId: "github_merge_pr",
      parameters: {
        repo: "Synap-core/app-bases",
        pr: 12,
        expectedHeadSha: "a524c103d1e2f3a4b5c6d7e8f9a0b1c2d3e4f5a6",
        base: "main",
      },
    };
    expect(proposalHeading(row, data).heading).toBe(
      "Merge app-bases#12 into main at a524c103"
    );
    // Arguments that do not name the act: the tool run's heading stands.
    expect(
      proposalHeading(row, { verbId: "github_merge_pr", parameters: {} })
        .heading
    ).not.toMatch(/^Merge /);
  });
});

describe("the card of a v2 app approval (W3d contract v1.2)", () => {
  it("reads data.access, projects included, with the names the filing door wrote", () => {
    const { appConnect } = proposalHeading(
      {
        targetType: "app",
        targetName: "Content Studio",
        proposalType: "connect",
      },
      {
        name: "Content Studio",
        access: {
          version: 2,
          permissions: ["entity.post.read"],
          read: { spaces: ["w-1"], projects: ["p-1"] },
          write: { spaces: [], projects: [] },
        },
        accessNames: { "w-1": "Content OS", "p-1": "Launch" },
      }
    );
    expect(appConnect).not.toBeNull();
    const text = appConnect!.lines.map((l) => l.text).join(" | ");
    expect(text).toContain("Content OS");
    expect(text).toContain("Launch");
  });
});

/*
 * Founder dogfood, 29 Nov 2026 (decision 7d6a2dcf): the header draws the
 * object's kind as its glyph, so its title is the verb and the name; the
 * sentence (`heading`) keeps the kind for the places with no glyph.
 */
describe("the heading names the object once", () => {
  it("a surface create says what it makes, by the payload's name", () => {
    const h = proposalHeading(
      {
        targetType: "surface",
        // The sentence a row filed before the backend fix stored as its name.
        targetName:
          'Create Document "Content Studio audit + shared read layer plan"',
        proposalType: "create",
      },
      {
        title:
          'Create Document "Content Studio audit + shared read layer plan"',
        name: "Content Studio audit + shared read layer plan",
        body: "document",
      }
    );
    expect(h.heading).toBe(
      'Create Document "Content Studio audit + shared read layer plan"'
    );
    expect(h.title).toBe(
      'Create "Content Studio audit + shared read layer plan"'
    );
    expect(h.heading).not.toMatch(/Surface/);
  });

  it("an automation archive names its automation from the pod's ref", () => {
    const id = "4f0c2a1e-1d2b-4c3d-8e9f-0a1b2c3d4e5f";
    const h = proposalHeading(
      {
        targetType: "automation",
        targetId: id,
        targetName: null,
        proposalType: "archive",
        objectRefs: {
          automationId: { id, kind: "automation", name: "Generate report" },
        },
      },
      { automationId: id }
    );
    expect(h.title).toBe('Archive "Generate report"');
    expect(h.heading).toBe('Archive Automation "Generate report"');
  });

  it("with no name the kind stays written: the only identity left", () => {
    const h = proposalHeading(
      { targetType: "automation", targetName: null, proposalType: "archive" },
      {}
    );
    expect(h.title).toBe("Archive Automation");
    expect(h.title).toBe(h.heading);
  });

  it("a special heading (a tool run) is its own title", () => {
    const h = proposalHeading(
      {
        targetType: "capability",
        targetName: null,
        proposalType: "capability.run",
        review: { toolRun: { action: "Create server", parameters: [] } },
      },
      {}
    );
    expect(h.title).toBe("Create server");
  });
});

describe("a package install names the package it installs (finding bc420849)", () => {
  /** The row `market.install` files for an agent (`marketplace-install.ts`). */
  const installRow = {
    targetType: "capability",
    targetId: "market:renderer-bundle:synap-renderers",
    targetName: null,
    proposalType: "capability.install",
  };

  it("a renderer pack reads as one, by its slug, never 'Install Tool'", () => {
    const h = proposalHeading(installRow, {
      slug: "synap-renderers",
      kind: "renderer-bundle",
      version: "h-63d10edd06dd",
      installReach: "pod",
    });
    expect(h.heading).toBe('Install Renderer pack "synap-renderers"');
    expect(h.title).toBe('Install "synap-renderers"');
    expect(h.heading).not.toMatch(/Tool/);
  });

  it("a catalog package reads its kind and the name the filing door stored", () => {
    // The stored `data.targetName` reaches the reader as the request's
    // `targetName` (`buildRequestFromProposal`).
    const h = proposalHeading(
      {
        ...installRow,
        targetId: "market:automation:weekly-digest",
        targetName: "Weekly digest",
      },
      { slug: "weekly-digest", kind: "automation", installReach: "workspace" }
    );
    expect(h.heading).toBe('Install Automation "Weekly digest"');
    expect(h.title).toBe('Install "Weekly digest"');
  });
});

describe("a lifecycle move names where it goes", () => {
  it('reads `Move "X" to Merged`, in the kind\'s own word for the status', () => {
    const h = proposalHeading(
      {
        targetType: "entity",
        targetName: "lab/dev-flow-lab#7 Lane K dry-run change",
        proposalType: "transition",
        statusMove: {
          property: "changeStatus",
          from: { key: "ready", label: "Ready", category: "active" },
          to: { key: "merged", label: "Merged", category: "done" },
        },
      },
      { property: "changeStatus", expectedFrom: "ready", to: "merged" }
    );
    expect(h.title).toBe(
      'Move "lab/dev-flow-lab#7 Lane K dry-run change" to Merged'
    );
    expect(h.heading).toBe(h.title);
  });

  it("without the pod's move it keeps the plain title", () => {
    const h = proposalHeading(
      { targetType: "entity", targetName: "Acme", proposalType: "transition" },
      {}
    );
    expect(h.title).not.toMatch(/ to /);
    expect(h.generic).toBe(true);
  });
});

describe("`generic` says whether the heading is a reading of its own", () => {
  // The pod's display door and the needs-you row take the heading only when
  // it is not generic; a wrong flag either drops a reading or overwrites an
  // agent's own sentence with a bare "Create Task".
  it("a capture, a move and an app's ask are readings; a plain create is not", () => {
    const capture = { operations: [], graphSource: "capture" };
    expect(
      proposalHeading(
        {
          targetType: "entity",
          proposalType: "import.graph",
          data: capture,
          request: { data: capture, summary: null },
          review: {
            graph: {
              entities: [
                { ref: "$op0", profileSlug: "decision", title: "Ship it" },
              ],
              relations: [],
            },
          },
        },
        capture
      ).generic
    ).toBe(false);
    expect(
      proposalHeading(
        {
          targetType: "entity",
          targetName: "Acme",
          proposalType: "transition",
          statusMove: {
            property: "stage",
            to: { key: "won", label: "Won", category: "done" },
          },
        },
        {}
      ).generic
    ).toBe(false);
    expect(proposalHeading(appConnectRow, payload).generic).toBe(false);
    const create = proposalHeading(
      { targetType: "entity", targetName: "Buy milk", proposalType: "create" },
      { profileSlug: "task", title: "Buy milk" }
    );
    expect(create.generic).toBe(true);
    expect(create.heading).toMatch(/^Create/);
  });
});

describe("an update says what it changes and to what", () => {
  const entityUpdate = (
    properties: Record<string, unknown>,
    extra = {},
    propertyLabels: Record<string, string> | null = { session: "Session" }
  ) => {
    const data = { entityId: "e1", properties, ...extra };
    return proposalHeading(
      {
        targetType: "entity",
        targetName: "Synap-core/backend#2063 feat(sync)",
        targetProfileSlug: "change",
        propertyLabels,
        proposalType: "update",
        data,
        request: { data, summary: null },
      },
      data
    );
  };

  it('a property-only update reads `Set session on "<name>"`, never a bare "Update"', () => {
    const h = entityUpdate({ session: "3fce1a95" });
    expect(h.heading).toBe(
      'Set session on "Synap-core/backend#2063 feat(sync)"'
    );
    expect(h.generic).toBe(false);
  });

  it("an update that also changes the title keeps the generic verb + kind + name", () => {
    const h = entityUpdate({ session: "x" }, { title: "New name" });
    expect(h.heading).not.toMatch(/^Set /);
    expect(h.heading).toBe(
      'Update Change "Synap-core/backend#2063 feat(sync)"'
    );
  });

  it("names a property by the pod's label, in the pod's language", () => {
    setAmbientCatalogLocale("fr");
    try {
      const h = entityUpdate({ session: "x" }, {}, { session: "Session" });
      expect(h.heading).toContain(" session sur «\u00a0Synap-core/backend");
      expect(h.heading).not.toContain(" on ");
    } finally {
      setAmbientCatalogLocale("en");
    }
  });

  it("a key the pod has no label for is not named: the generic update, never a humanized raw key", () => {
    const h = entityUpdate({ mystery_key: "x" }, {}, { session: "Session" });
    expect(h.heading).toBe(
      'Update Change "Synap-core/backend#2063 feat(sync)"'
    );
    expect(h.setsProperties).toBe(false);
    expect(entityUpdate({ session: "x" }, {}, null).setsProperties).toBe(false);
  });

  it("a rule reads `Update Rule`, never `Update Tool`", () => {
    const h = proposalHeading(
      {
        targetType: "skill",
        targetName: "github-ci",
        targetProfileSlug: "rule",
        proposalType: "update",
      },
      {}
    );
    expect(h.heading).toBe('Update Rule "github-ci"');
  });

  it("a playbook run names the playbook", () => {
    const h = proposalHeading(
      {
        targetType: "playbook",
        targetName: "Unfold a thought",
        proposalType: "run",
      },
      {}
    );
    expect(h.heading).toContain('"Unfold a thought"');
  });
});

describe("a removal of many records is titled by what goes", () => {
  const titleOf = (kinds: Array<{ kind: string | null; count: number }>) =>
    proposalHeading({
      targetType: "entity",
      targetName: null,
      proposalType: "delete_pack",
      // As a list row carries it: the counts, without the records.
      data: {
        data: {
          schema: "delete_pack/1",
          batchId: "b",
          total: kinds.reduce((n, k) => n + k.count, 0),
          kinds,
        },
      },
    } as never).heading;

  afterEach(() => setAmbientCatalogLocale("en"));

  it("one kind, two kinds, more", () => {
    expect(titleOf([{ kind: "note", count: 6400 }])).toBe("Delete 6,400 notes");
    expect(
      titleOf([
        { kind: "note", count: 12 },
        { kind: "task", count: 1 },
      ])
    ).toBe("Delete 12 notes and 1 task");
    expect(
      titleOf([
        { kind: "note", count: 2 },
        { kind: "task", count: 1 },
        { kind: "person", count: 1 },
      ])
    ).toBe("Delete 4 records");
  });

  it("in French", () => {
    setAmbientCatalogLocale("fr");
    expect(titleOf([{ kind: "note", count: 6400 }])).toMatch(
      /^Supprimer 6\s400 notes$/
    );
  });
});

describe("a copy of a view for one person", () => {
  const row = { targetType: "share", targetName: null, proposalType: "create" };
  const asked = {
    op: "share_view",
    viewName: "Open deals",
    inviteEmail: "zoe@example.com",
  };
  afterEach(() => setAmbientCatalogLocale("en"));

  it("says what goes and to whom", () => {
    expect(proposalHeading(row, asked)).toMatchObject({
      heading: 'Send a copy of "Open deals" to zoe@example.com',
      title: 'Send a copy of "Open deals" to zoe@example.com',
      generic: false,
    });
    setAmbientCatalogLocale("fr");
    expect(proposalHeading(row, asked).heading).toBe(
      "Envoyer une copie de «\u00a0Open deals\u00a0» à zoe@example.com"
    );
  });

  it("another share keeps its own title", () => {
    expect(
      proposalHeading(row, { ...asked, op: "share_page" }).heading
    ).not.toContain("copy");
  });
});
