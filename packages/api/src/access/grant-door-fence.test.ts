/**
 * The scoped-key door fence (W1). Rows rule out: a fence that only checks GET
 * (POST reads leak), one that blocks writes (gate already bounds them), one
 * that blocks the seamed reads a site needs, and a full-access key fenced.
 */
import { describe, expect, it } from "vitest";
import {
  WORK_RELEASE_SOURCE_STATES,
  type WorkReleasePart,
} from "@synap-core/types/work-release";
import {
  AI_MARKET_VERBS,
  AI_WEB_VERBS,
  AI_READ_PROPOSE_ROLE_ID,
  aiDefaultCapabilities,
  GRANT_PRESETS,
} from "@synap-core/types/grants";
import { toolDefinition } from "../routers/mcp/define-tool.js";
import {
  GRANT_DOOR_UNSUPPORTED,
  hubRouteClass,
  GRANT_OWNER_WIDE_UNSUPPORTED,
  GRANT_WRITE_DOOR_UNSUPPORTED,
  discoverGrantReach,
  FENCED_RAW_VERBS,
  fenceRefusalCode,
  fencedRawVerbPermission,
  FRAME_READ_FULL,
  frameReadsWhole,
  frameRoomAdmission,
  grantReadsInSpace,
  isFencedGrant,
  isUnboundedFullAccess,
  mcpToolAllowed,
  needsYouReadableWhole,
  ownerWideDoorAllowed,
  packagePreflightReadable,
  restDoorAllowed,
  restDoorRefusal,
  runDetailReadable,
  skillReadableByGrant,
  statusOfReach,
  sessionPacketReadable,
  TRPC_KEY_MUTATION_DOORS,
  trpcProcedureAllowed,
  trpcRefusalMessage,
  timelineReach,
  workGraphReach,
  workReleaseReach,
  WORKER_VIEW_SUBJECTS,
} from "./grant-door-fence.js";

describe("isFencedGrant", () => {
  it("fences a narrow grant, never a legacy key or the explicit '*'", () => {
    const g = (...scopes: string[][]) => ({
      scopes: scopes.map((permissions) => ({ permissions })),
      clientId: null,
    });
    expect(isFencedGrant(g(["entity.read"]))).toBe(true);
    expect(isFencedGrant(g([]))).toBe(true); // deny-all
    expect(isFencedGrant(g(["*"]))).toBe(false);
    // A key is unfenced only when EVERY scope is full access.
    expect(isFencedGrant(g(["*"], ["entity.read"]))).toBe(true);
    expect(isFencedGrant(null)).toBe(false);
  });
  it("fences a `*` pinned to a space, project or object (S1)", () => {
    const pinned = (narrowing: Record<string, string[]>) =>
      ({
        scopes: [{ permissions: ["*"], ...narrowing }],
        clientId: null,
      }) as never;
    expect(isFencedGrant(pinned({ workspaceIds: ["w1"] }))).toBe(true);
    expect(isFencedGrant(pinned({ projectIds: ["p1"] }))).toBe(true);
    expect(isFencedGrant(pinned({ entityIds: ["e1"] }))).toBe(true);
    // One pinned scope beside an unbounded one keeps the key fenced.
    expect(
      isFencedGrant({
        scopes: [
          { permissions: ["*"] },
          { permissions: ["*"], workspaceIds: ["w1"] },
        ],
        clientId: null,
      } as never)
    ).toBe(true);
  });
});

const key = (...scopes: Array<Record<string, unknown>>) =>
  ({ scopes, clientId: null }) as never;
const AI = key({
  permissions: GRANT_PRESETS.find((r) => r.id === AI_READ_PROPOSE_ROLE_ID)!
    .grant.permissions,
});
const DOC_ONLY = key({ permissions: ["document.read"] });
/** The AI preset without the marketplace verbs (F2): it reaches no run. */
const AI_WITHOUT_MARKET = key({
  permissions: GRANT_PRESETS.find(
    (r) => r.id === AI_READ_PROPOSE_ROLE_ID
  )!.grant.permissions.filter(
    (p) => !AI_MARKET_VERBS.includes(p) && !AI_WEB_VERBS.includes(p)
  ),
});
/** A uuid: every id a declared door names is one. */
const U = "3f2a1b4c-5d6e-4f70-8192-a3b4c5d6e7f8";

describe("restDoorAllowed", () => {
  it.each([
    ["GET", `/entities/${U}`, true],
    ["GET", `/users/${U}/entities`, true],
    ["GET", "/users/me/entities", true],
    ["GET", `/documents/${U}/raw`, true],
    ["GET", "/brand/kit", true],
    ["GET", `/threads/${U}/messages`, true],
    ["GET", "/focus-sessions", true],
    ["GET", "/focus-sessions/owed", true], // seamed: sessionReadableWhere
    ["GET", "/focus-sessions/s1", false], // not a uuid: no declaration admits it
    ["GET", `/projects/${U}`, true],
    // Seamed (`scopedDb` on playbooks, grant-clipped method count): a scoped
    // key finds the process it may run. A uuid id only.
    ["GET", "/playbooks", true],
    ["GET", "/playbooks/11111111-1111-4111-8111-111111111111", true],
    ["GET", "/playbooks/promote-from-session", false],
    ["POST", "/playbooks/11111111-1111-4111-8111-111111111111/run", true], // a write — bounded by the gate
    ["GET", `/projects/${U}/path`, false], // userVisibleWhere sessions — not migrated
    // The list door: seamed; its ?q= (Typesense) branch is refused by the
    // route itself for a limited key (entities.scoped-key-list.pglite.test.ts).
    ["GET", "/entities", true],
    ["GET", "/entities/", true],
    // The search door reads through the entity floor for a fenced grant (withinGrantSearchHits); its siblings do not.
    ["GET", "/search", true],
    ["GET", "/search/", true],
    ["GET", "/search/collection", false],
    ["GET", "/search/documents", false],
    ["GET", "/vector-search", false],
    ["GET", "/knowledge", false],
    ["GET", "/compacted-states/latest", false],
    ["POST", "/knowledge/ask", false],
    ["POST", "/entities/retrieve", false],
    ["POST", "/entities", true], // a write — bounded by the gate
    // Seamed: the standing read floors its answer by the grant (fence1).
    ["POST", "/workspaces/ensure-template", true],
    ["PATCH", `/entities/${U}`, true],
    ["DELETE", `/entities/${U}`, true],
  ] as const)("%s %s → %s", (method, path, ok) => {
    expect(restDoorAllowed(method, path, DOC_ONLY)).toBe(ok);
  });
});

describe("GET /runs/:id (one run): admitted to a key that reads playbooks, narrowed by the route", () => {
  const R = "11111111-1111-4111-8111-111111111111";
  it("an app pinned to its space with playbook.read is admitted; the route narrows it", () => {
    const app = key({
      permissions: ["playbook.read", "entity.*.read"],
      workspaceIds: ["w1"],
    });
    expect(restDoorAllowed("GET", `/runs/${R}`, app)).toBe(true);
    expect(runDetailReadable(app)).toBe(false);
  });
  it("a key with no playbook read, or deny-all, stays refused", () => {
    expect(restDoorAllowed("GET", `/runs/${R}`, DOC_ONLY)).toBe(false);
    expect(restDoorAllowed("GET", `/runs/${R}`, key({ permissions: [] }))).toBe(
      false
    );
  });
  it("the run list and another run door are not admitted by it", () => {
    const app = key({ permissions: ["playbook.read"], workspaceIds: ["w1"] });
    expect(restDoorAllowed("GET", "/runs", app)).toBe(false);
    expect(restDoorAllowed("GET", `/runs/${R}/activity`, app)).toBe(false);
  });
  it("the whole detail: unfenced, or one scope reading every subject unbounded", () => {
    expect(runDetailReadable(null)).toBe(true);
    expect(runDetailReadable(key({ permissions: ["*"] }))).toBe(true);
    expect(
      runDetailReadable(
        key({
          permissions: [
            "playbook.read",
            "session.read",
            "channel.read",
            "proposal.read",
            "entity.*.read",
            "link.read",
            "event.*.read",
            "agent.read",
          ],
        })
      )
    ).toBe(true);
    // The same permissions pinned to a space: narrowed.
    expect(
      runDetailReadable(key({ permissions: ["*"], workspaceIds: ["w1"] }))
    ).toBe(false);
  });
});

describe("GET /workers: admitted to a key that reads playbooks, a worker shown where it reads runs and approvals", () => {
  it("an app pinned to its space with playbook.read is admitted; without it, refused", () => {
    expect(
      restDoorAllowed(
        "GET",
        "/workers",
        key({ permissions: ["playbook.read"], workspaceIds: ["w1"] })
      )
    ).toBe(true);
    expect(
      restDoorAllowed(
        "GET",
        "/workers",
        key({ permissions: ["automation.read", "proposal.read"] })
      )
    ).toBe(false);
    expect(restDoorAllowed("GET", "/workers", key({ permissions: [] }))).toBe(
      false
    );
  });
  it("grantReadsInSpace: every subject, in that space, never through a project or object pin", () => {
    const both = ["automation.read", "proposal.read"];
    const g = (scope: Record<string, unknown>) =>
      grantReadsInSpace(key(scope), WORKER_VIEW_SUBJECTS, "w1");
    expect(g({ permissions: both, workspaceIds: ["w1"] })).toBe(true);
    expect(g({ permissions: both })).toBe(true); // unpinned
    expect(g({ permissions: ["*"] })).toBe(true);
    expect(g({ permissions: both, workspaceIds: ["w2"] })).toBe(false);
    expect(g({ permissions: ["automation.read"], workspaceIds: ["w1"] })).toBe(
      false
    );
    expect(
      g({ permissions: both, workspaceIds: ["w1"], projectIds: ["p1"] })
    ).toBe(false);
    expect(g({ permissions: both, entityIds: ["e1"] })).toBe(false);
    expect(g({ permissions: [] })).toBe(false);
    // A row in no space: only an unpinned scope reads it.
    expect(
      grantReadsInSpace(
        key({ permissions: both, workspaceIds: ["w1"] }),
        WORKER_VIEW_SUBJECTS,
        null
      )
    ).toBe(false);
    // Two scopes, one subject each, both in the space: read (as the seams).
    expect(
      grantReadsInSpace(
        key(
          { permissions: ["automation.read"], workspaceIds: ["w1"] },
          { permissions: ["proposal.read"], workspaceIds: ["w1"] }
        ),
        WORKER_VIEW_SUBJECTS,
        "w1"
      )
    ).toBe(true);
  });
});

describe("GET /agent-skills/executable: an AI turn reads the skills its skill.read reaches (decision 88c51839 #1)", () => {
  const LIST = "/agent-skills/executable";
  const ONE = `/agent-skills/executable/${U}`;
  it("admits a key holding skill.read, pinned or not: the hub door narrows the rows", () => {
    for (const grant of [
      key({ permissions: ["skill.read"] }),
      key({ permissions: ["skill.read"], workspaceIds: ["w1"] }),
      // The Synap AI ceiling is held as an app (`clientId: synap-ai`).
      { scopes: [{ permissions: ["skill.read"] }], clientId: "synap-ai" },
    ] as never[]) {
      expect(restDoorAllowed("GET", LIST, grant)).toBe(true);
      expect(restDoorAllowed("GET", ONE, grant)).toBe(true);
    }
  });
  it("refuses a key without skill.read, naming it; a deny-all key too", () => {
    for (const path of [LIST, ONE]) {
      expect(restDoorAllowed("GET", path, DOC_ONLY)).toBe(false);
      expect(restDoorAllowed("GET", path, key({ permissions: [] }))).toBe(
        false
      );
      expect(restDoorRefusal("GET", path, DOC_ONLY).missing).toEqual([
        "skill.read",
      ]);
    }
  });
  it("only a uuid: a static sibling is not admitted by the :id declaration", () => {
    expect(
      restDoorAllowed(
        "GET",
        "/agent-skills/executable/abc",
        key({ permissions: ["skill.read"] })
      )
    ).toBe(false);
  });
  it("skillReadableByGrant: a row in the scope's space, or any row for an unpinned scope", () => {
    const inW1 = key({ permissions: ["skill.read"], workspaceIds: ["w1"] });
    expect(skillReadableByGrant(null, "w2")).toBe(true); // a person
    expect(skillReadableByGrant(key({ permissions: ["*"] }), null)).toBe(true);
    expect(
      skillReadableByGrant(key({ permissions: ["skill.read"] }), "w2")
    ).toBe(true);
    expect(
      skillReadableByGrant(key({ permissions: ["skill.read"] }), null)
    ).toBe(true);
    expect(skillReadableByGrant(inW1, "w1")).toBe(true);
    expect(skillReadableByGrant(inW1, "w2")).toBe(false);
    // A pod-wide or personal skill is in no space: a space pin never reads it.
    expect(skillReadableByGrant(inW1, null)).toBe(false);
    // skill.read must be held IN that place, not anywhere.
    expect(
      skillReadableByGrant(
        key(
          { permissions: ["skill.read"], workspaceIds: ["w1"] },
          { permissions: ["entity.*.read"], workspaceIds: ["w2"] }
        ),
        "w2"
      )
    ).toBe(false);
    expect(
      skillReadableByGrant(
        key({ permissions: ["skill.read"], projectIds: ["p1"] }),
        "w1"
      )
    ).toBe(false);
    expect(skillReadableByGrant(DOC_ONLY, null)).toBe(false);
  });
});

describe("declared session read doors (a scoped agent key reads its session)", () => {
  const S = "11111111-1111-4111-8111-111111111111";
  const SESSION_DOORS = [
    `/focus-sessions/${S}`,
    `/focus-sessions/${S}/`,
    `/focus-sessions/${S}/evaluations`,
    `/focus-sessions/${S}/answers`,
    `/focus-sessions/${S}/answers/wait`,
    `/focus-sessions/${S}/document`,
  ];
  it.each(SESSION_DOORS)("the AI preset may GET %s", (path) => {
    expect(restDoorAllowed("GET", path, AI)).toBe(true);
  });
  const PINNED_AI = key({
    permissions: GRANT_PRESETS.find((r) => r.id === AI_READ_PROPOSE_ROLE_ID)!
      .grant.permissions,
    workspaceIds: ["w1"],
  });
  it.each(SESSION_DOORS)(
    "GET %s fails closed for a key missing a subject, or deny-all",
    (path) => {
      expect(restDoorAllowed("GET", path, DOC_ONLY)).toBe(false);
      expect(restDoorAllowed("GET", path, key({ permissions: [] }))).toBe(
        false
      );
    }
  );
  it.each(SESSION_DOORS.filter((p) => !/^\/focus-sessions\/[^/]+\/?$/.test(p)))(
    "GET %s fails closed for a pinned key (an aggregate read)",
    (path) => {
      expect(restDoorAllowed("GET", path, PINNED_AI)).toBe(false);
    }
  );
  it("the session itself is admitted to a pinned key: the route narrows it", () => {
    // An app's grant is always pinned to spaces. The route reads the row
    // through the grant and withholds the packet (sessionPacketReadable).
    expect(restDoorAllowed("GET", `/focus-sessions/${S}`, PINNED_AI)).toBe(
      true
    );
    expect(
      restDoorAllowed(
        "GET",
        `/focus-sessions/${S}`,
        key({ permissions: ["session.read"], workspaceIds: ["w1"] })
      )
    ).toBe(true);
    expect(sessionPacketReadable(PINNED_AI)).toBe(false);
  });
  it("each route needs the subjects IT reads, not one blanket switch", () => {
    const sessionAndRoom = key({
      permissions: ["session.read", "channel.read"],
    });
    expect(
      restDoorAllowed("GET", `/focus-sessions/${S}/answers`, sessionAndRoom)
    ).toBe(true);
    expect(
      restDoorAllowed("GET", `/focus-sessions/${S}/evaluations`, sessionAndRoom)
    ).toBe(true);
    // The wait door also reads proposals.
    expect(
      restDoorAllowed(
        "GET",
        `/focus-sessions/${S}/answers/wait`,
        sessionAndRoom
      )
    ).toBe(false);
    // The session itself: the row, but not the packet (it reads far more).
    expect(restDoorAllowed("GET", `/focus-sessions/${S}`, sessionAndRoom)).toBe(
      true
    );
    expect(sessionPacketReadable(sessionAndRoom)).toBe(false);
  });
  it("the packet: every unfenced caller, a fenced key only when it reads all of it", () => {
    expect(sessionPacketReadable(undefined)).toBe(true);
    expect(sessionPacketReadable(key({ permissions: ["*"] }))).toBe(true);
    expect(sessionPacketReadable(AI)).toBe(true);
    expect(sessionPacketReadable(DOC_ONLY)).toBe(false);
    expect(sessionPacketReadable(key({ permissions: [] }))).toBe(false);
  });
  it("only uuid-shaped ids: a static sibling is not admitted by the declaration", () => {
    expect(restDoorAllowed("GET", "/focus-sessions/ambient", AI)).toBe(false);
    expect(restDoorAllowed("GET", `/focus-sessions/${S}/other`, AI)).toBe(
      false
    );
  });
});

describe("one proposal by id: Hub GET /proposals/:id is the MCP door's rule (finding 9a415c59)", () => {
  const P = `/proposals/${U}`;
  /** The live shape of a computer's agent key: one unpinned scope. */
  const AGENT = key({ permissions: ["proposal.read", "entity.*.read"] });
  const PINNED = key({
    permissions: ["proposal.read", "entity.*.read"],
    workspaceIds: ["w1"],
  });
  const PROPOSALS_ONLY = key({ permissions: ["proposal.read"] });
  const DENY_ALL = key({ permissions: [] });

  it("an agent's key reads one proposal over REST, as it does over MCP", () => {
    expect(restDoorAllowed("GET", P, AGENT)).toBe(true);
    expect(restDoorAllowed("GET", `${P}/`, AGENT)).toBe(true);
    expect(restDoorAllowed("GET", P, AI)).toBe(true);
  });

  it("a key the grant does not let read every proposal is still refused", () => {
    // The route reads on the person's floor, not through the grant: a pinned
    // key or one missing a subject would see rows its grant does not reach.
    expect(restDoorAllowed("GET", P, PINNED)).toBe(false);
    expect(restDoorAllowed("GET", P, PROPOSALS_ONLY)).toBe(false);
    expect(restDoorAllowed("GET", P, DOC_ONLY)).toBe(false);
    expect(restDoorAllowed("GET", P, DENY_ALL)).toBe(false);
  });

  it("REST and MCP answer the same for every key: one rule, not two", () => {
    for (const g of [AGENT, PINNED, PROPOSALS_ONLY, DOC_ONLY, DENY_ALL, AI])
      expect(restDoorAllowed("GET", P, g)).toBe(
        mcpToolAllowed(toolDefinition("synap_get_proposal")?.access, g)
      );
  });

  it("only a uuid: a static sibling or a short id is not admitted", () => {
    expect(restDoorAllowed("GET", "/proposals/dev-approval", AGENT)).toBe(
      false
    );
    expect(restDoorAllowed("GET", "/proposals/0f130009", AGENT)).toBe(false);
    expect(restDoorAllowed("GET", `${P}/revert`, AGENT)).toBe(false);
  });

  it("the full-access key is not fenced; the decision doors stay writes", () => {
    expect(isFencedGrant(key({ permissions: ["*"] }))).toBe(false);
    expect(restDoorAllowed("POST", `${P}/approve`, AGENT)).toBe(true);
    expect(restDoorAllowed("POST", `${P}/reject`, AGENT)).toBe(true);
  });
});

describe("ids are uuids: a static sibling is never admitted (R1)", () => {
  // Every door that names an id, with the static word a future sibling route
  // could take. Before R1 these were `[^/]+`, so `/projects/summary` would
  // have been read as a seamed project.
  const DOORS = [
    "/entities/:id",
    "/entities/:id/connections",
    "/entities/:id/facets",
    "/documents/:id",
    "/documents/:id/raw",
    "/files/:id/url",
    "/projects/:id",
    "/projects/:id/outputs",
    "/projects/:id/digest",
    "/tracks/:id",
    "/commands/:id",
    "/threads/:id/messages",
    "/threads/:id/branches",
    "/playbooks/:id",
    "/users/:id/entities",
  ];
  it.each(DOORS)("GET %s admits a uuid, not a static word", (door) => {
    expect(restDoorAllowed("GET", door.replace(":id", U), DOC_ONLY)).toBe(true);
    expect(restDoorAllowed("GET", `${door.replace(":id", U)}/`, DOC_ONLY)).toBe(
      true
    );
    for (const word of ["summary", "search", "abc", `${U}x`]) {
      expect(
        restDoorAllowed("GET", door.replace(":id", word), DOC_ONLY),
        door.replace(":id", word)
      ).toBe(false);
    }
  });
  it("a POST read names a uuid too", () => {
    expect(restDoorAllowed("POST", `/files/${U}/transcribe`, DOC_ONLY)).toBe(
      true
    );
    // Not a declared read, so (today) a write the gate bounds: the fence lets
    // it through and the route answers 400 for a non-uuid id.
    expect(hubRouteClass("POST", "/files/summary/transcribe")).toBe("write");
    expect(hubRouteClass("POST", `/files/${U}/transcribe`)).toBe("read");
  });
});

describe("POST reads declared in R1 (were open as writes)", () => {
  const COMPUTER = key({ permissions: aiDefaultCapabilities() });
  const PINNED = key({
    permissions: aiDefaultCapabilities(),
    workspaceIds: ["w1"],
  });
  const APP = key({
    permissions: ["entity.read", "entity.create", "session.read"],
    workspaceIds: ["w1"],
  });
  it.each([
    "/entities/recall",
    "/identity/resolve",
    "/routing/resolve",
    "/rules/classify",
    "/capture/cluster-tabs",
  ])("POST %s is a seamed read: every scoped key passes", (path) => {
    expect(hubRouteClass("POST", path)).toBe("read");
    for (const grant of [DOC_ONLY, PINNED, APP]) {
      expect(restDoorAllowed("POST", path, grant)).toBe(true);
    }
  });
  it("POST /packages/preflight reads what GET /workspaces reads (finding 634bbbfc)", () => {
    expect(hubRouteClass("POST", "/packages/preflight")).toBe("read");
    expect(restDoorAllowed("POST", "/packages/preflight", COMPUTER)).toBe(true);
    expect(packagePreflightReadable(COMPUTER)).toBe(true);
    for (const grant of [PINNED, APP, DOC_ONLY, key({ permissions: [] })]) {
      expect(restDoorAllowed("POST", "/packages/preflight", grant)).toBe(false);
    }
  });
  // Rules out: an app that may ask to install a package refused the preview
  // of what it asks for (L7 "Add to my pod"), and that app reading the pod's
  // parts of it (the kinds, spaces and rows an install would touch).
  it("POST /packages/preflight admits a key holding package.install, with the pod's parts withheld", () => {
    const APP_INSTALL = key({
      permissions: ["entity.read", "package.install"],
      workspaceIds: ["w1"],
    });
    expect(restDoorAllowed("POST", "/packages/preflight", APP_INSTALL)).toBe(
      true
    );
    expect(packagePreflightReadable(APP_INSTALL)).toBe(false);
    // Another package verb is not the ask.
    expect(
      restDoorAllowed(
        "POST",
        "/packages/preflight",
        key({ permissions: ["package.read"], workspaceIds: ["w1"] })
      )
    ).toBe(false);
  });
  it("POST /focus-sessions/:id/recall needs every subject recall reads, unnarrowed", () => {
    const path = `/focus-sessions/${U}/recall`;
    expect(hubRouteClass("POST", path)).toBe("read");
    expect(restDoorAllowed("POST", path, AI)).toBe(true);
    for (const grant of [PINNED, APP, DOC_ONLY]) {
      expect(restDoorAllowed("POST", path, grant)).toBe(false);
    }
  });
  it("POST /skills/:id/dry-run is refused to every fenced key", () => {
    const path = `/skills/${U}/dry-run`;
    expect(hubRouteClass("POST", path)).toBe("read");
    for (const grant of [AI, COMPUTER, PINNED, APP]) {
      expect(restDoorAllowed("POST", path, grant)).toBe(false);
    }
  });
});

describe("self-introspection doors", () => {
  // A computer / agent key from the device flow carries the AI preset; it must
  // still learn who it is (2026-10-11: Claude Code's installer got 403 here).
  const denyAll = key({ permissions: [] });
  // An app's token: pinned to a space, plus pod-wide reads, naming the app.
  const appToken = {
    scopes: [
      { permissions: ["entity.note.create"], workspaceIds: ["w1"] },
      { permissions: ["playbook.read"] },
    ],
    clientId: "app_00000000-0000-4000-8000-000000000001",
  } as never;
  it.each(["/users/me", "/auth/status", "/auth/grant"])(
    "GET %s is open to every scoped key",
    (path) => {
      for (const grant of [AI, DOC_ONLY, appToken, denyAll]) {
        expect(restDoorAllowed("GET", path, grant)).toBe(true);
      }
    }
  );
  it("is exact: another user's record is not self", () => {
    expect(restDoorAllowed("GET", "/users/someone-else", AI)).toBe(false);
  });
});

describe("mcpToolAllowed", () => {
  it("read tools only when seamed; classified write tools always", () => {
    expect(
      mcpToolAllowed(toolDefinition("synap_get_entities")?.access, DOC_ONLY)
    ).toBe(true);
    expect(mcpToolAllowed(toolDefinition("synap_ask")?.access, DOC_ONLY)).toBe(
      false
    );
    expect(
      mcpToolAllowed(toolDefinition("synap_create_entity")?.access, DOC_ONLY)
    ).toBe(true);
    expect(
      mcpToolAllowed(toolDefinition("synap_not_classified")?.access, AI)
    ).toBe(false);
  });
  it("an unclassified non-read tool is refused (closed by default, R1)", () => {
    expect(
      mcpToolAllowed(toolDefinition("synap_not_classified")?.access, AI)
    ).toBe(false);
    expect(
      mcpToolAllowed(toolDefinition("synap_not_classified")?.access, AI)
    ).toBe(false);
  });
  it("a write tool that returns rows passes its read door", () => {
    const PINNED_AI = key({
      permissions: GRANT_PRESETS.find((r) => r.id === AI_READ_PROPOSE_ROLE_ID)!
        .grant.permissions,
      workspaceIds: ["w1"],
    });
    // The same rule as its REST twin GET /focus-sessions/:id/answers/wait.
    const S = "11111111-1111-4111-8111-111111111111";
    for (const grant of [AI, PINNED_AI, DOC_ONLY]) {
      expect(
        mcpToolAllowed(toolDefinition("synap_wait_for_answer")?.access, grant)
      ).toBe(
        restDoorAllowed("GET", `/focus-sessions/${S}/answers/wait`, grant)
      );
    }
    expect(
      mcpToolAllowed(toolDefinition("synap_wait_for_answer")?.access, AI)
    ).toBe(true);
    expect(
      mcpToolAllowed(toolDefinition("synap_wait_for_answer")?.access, PINNED_AI)
    ).toBe(false);
    expect(
      mcpToolAllowed(toolDefinition("synap_get_channel")?.access, AI)
    ).toBe(true);
    expect(
      mcpToolAllowed(toolDefinition("synap_get_channel")?.access, PINNED_AI)
    ).toBe(false);
    expect(
      mcpToolAllowed(toolDefinition("synap_get_channel")?.access, DOC_ONLY)
    ).toBe(false);
  });
  it.each([
    "synap_ask",
    "synap_orient",
    "synap_find",
    "synap_get_entity",
    "synap_list_sessions",
  ])("the AI preset may call %s", (tool) => {
    expect(mcpToolAllowed(toolDefinition(tool)?.access, AI)).toBe(true);
  });
  it("an aggregate door needs EVERY subject it reads, unnarrowed", () => {
    // document.read alone does not read the entities ask returns.
    expect(mcpToolAllowed(toolDefinition("synap_ask")?.access, DOC_ONLY)).toBe(
      false
    );
    // Every subject, but only one kind of entity: ask cannot narrow to it.
    const oneKind = key({
      permissions: [
        "entity.note.read",
        "document.read",
        "relation.read",
        "proposal.read",
        "preference.read",
        "project.read",
      ],
    });
    expect(mcpToolAllowed(toolDefinition("synap_ask")?.access, oneKind)).toBe(
      false
    );
    // Every subject, but narrowed to one workspace: refused.
    const ai = GRANT_PRESETS.find((r) => r.id === AI_READ_PROPOSE_ROLE_ID)!
      .grant.permissions;
    expect(
      mcpToolAllowed(
        toolDefinition("synap_ask")?.access,
        key({ permissions: ai, workspaceIds: ["w1"] })
      )
    ).toBe(false);
    // The same scope beside an unnarrowed one passes (any ONE scope suffices).
    expect(
      mcpToolAllowed(
        toolDefinition("synap_ask")?.access,
        key({ permissions: ai, workspaceIds: ["w1"] }, { permissions: ai })
      )
    ).toBe(true);
    // The diagnose door is NARROWED (the service narrows itself): admitted for
    // a key that reads entities, refused for one that does not.
    expect(mcpToolAllowed(toolDefinition("synap_diagnose")?.access, AI)).toBe(
      true
    );
    expect(
      mcpToolAllowed(toolDefinition("synap_diagnose")?.access, DOC_ONLY)
    ).toBe(false);
  });
  it("a deny-all key passes no declared door, even one that reads no subject", () => {
    const denyAll = key({ permissions: [] });
    expect(
      mcpToolAllowed(toolDefinition("synap_load_skill")?.access, denyAll)
    ).toBe(false);
    expect(mcpToolAllowed(toolDefinition("synap_ask")?.access, denyAll)).toBe(
      false
    );
    expect(restDoorAllowed("POST", "/knowledge/ask", denyAll)).toBe(false);
    expect(
      mcpToolAllowed(toolDefinition("synap_load_skill")?.access, DOC_ONLY)
    ).toBe(true);
    expect(mcpToolAllowed(toolDefinition("synap_load_skill")?.access, AI)).toBe(
      true
    );
  });
  it("hub POST reads follow the same declaration", () => {
    expect(restDoorAllowed("POST", "/knowledge/ask", AI)).toBe(true);
    expect(restDoorAllowed("POST", "/knowledge/ask", DOC_ONLY)).toBe(false);
    expect(restDoorAllowed("POST", "/diagnose", AI)).toBe(true);
    expect(restDoorAllowed("POST", "/diagnose", DOC_ONLY)).toBe(false);
    // F2 (19 Dec 2026): the AI preset holds the marketplace verbs, which it
    // asks for by name at /capabilities/execute (the route checks the verb);
    // without them it still reaches no run.
    expect(restDoorAllowed("POST", "/capabilities/execute", AI)).toBe(true);
    expect(
      restDoorAllowed("POST", "/capabilities/execute", AI_WITHOUT_MARKET)
    ).toBe(false);
  });
});

// Intent actions (decision 3A, 2026-10-28): the two capability doors admit a
// key holding `capability.<intent>.run` (or the older `capability.run`), pinned
// to spaces as an app's always is; the route then checks the intent and the
// space it is asked about. Rules out: the AI preset (attach / renderer_set /
// create) reaching a run, a read-only key reaching it, and a run grant on one
// intent opening every other door.
describe("the intent actions doors admit a key that runs an intent", () => {
  const POSTER = key({
    permissions: ["capability.publish_post.run"],
    workspaceIds: ["w1"],
  });
  const ANY_RUN = key({
    permissions: ["capability.run"],
    workspaceIds: ["w1"],
  });
  it.each([
    ["GET", "/capabilities/actions"],
    ["POST", "/capabilities/execute"],
  ])("%s %s", (method, path) => {
    expect(restDoorAllowed(method, path, POSTER)).toBe(true);
    expect(restDoorAllowed(method, path, ANY_RUN)).toBe(true);
    expect(restDoorAllowed(method, path, AI_WITHOUT_MARKET)).toBe(false);
    expect(restDoorAllowed(method, path, DOC_ONLY)).toBe(false);
  });
  it("a marketplace verb opens the execute door only (F2), not the intent list", () => {
    const SEARCHER = key({ permissions: ["market.search"] });
    expect(restDoorAllowed("POST", "/capabilities/execute", SEARCHER)).toBe(
      true
    );
    expect(restDoorAllowed("POST", "/capabilities/execute", AI)).toBe(true);
    expect(restDoorAllowed("GET", "/capabilities/actions", SEARCHER)).toBe(
      false
    );
    expect(restDoorAllowed("GET", "/capabilities/actions", AI)).toBe(false);
  });
  it("health.read opens the execute door only (22 Dec 2026), for pod_health.read_section by name", () => {
    const HEALTH = key({ permissions: ["health.read"] });
    expect(restDoorAllowed("POST", "/capabilities/execute", HEALTH)).toBe(true);
    expect(restDoorAllowed("GET", "/capabilities/actions", HEALTH)).toBe(false);
    expect(restDoorAllowed("POST", "/diagnose", HEALTH)).toBe(false);
    expect(fencedRawVerbPermission("pod_health.read_section")).toBe(
      "health.read"
    );
  });
  it("the verbs a fenced key may name are a short named list, each with its own permission", () => {
    expect([...FENCED_RAW_VERBS].sort()).toEqual([
      "market.install",
      "market.search",
      "perf.report",
      "pod_health.read_section",
      "web.search",
    ]);
    expect(fencedRawVerbPermission("web.search")).toBe("web.search");
    expect(fencedRawVerbPermission("web.read")).toBeNull();
    expect(fencedRawVerbPermission("perf.report")).toBe("perf.read");
    expect(fencedRawVerbPermission("market.search")).toBe("market.search");
    expect(fencedRawVerbPermission("market.install")).toBe("market.install");
    // Every other verb (and no inherited key) is not one: intent-only.
    for (const verb of [
      "gmail_send",
      "measure.check",
      "pod_health",
      "pod_health.*",
      "constructor",
      "toString",
    ])
      expect(fencedRawVerbPermission(verb), verb).toBeNull();
  });
  it("a run grant opens no other door", () => {
    expect(restDoorAllowed("GET", "/capabilities", POSTER)).toBe(false);
    expect(restDoorAllowed("POST", "/diagnose", POSTER)).toBe(false);
  });
  it("a refused run names the run it needs, not a read", () => {
    const r = restDoorRefusal(
      "POST",
      "/capabilities/execute",
      AI_WITHOUT_MARKET
    );
    expect(r.missing).toEqual(["capability.run"]);
    expect(r.error).toContain("does not let it run this");
    expect(r.error).toContain("'capability.run'");
    expect(r.error).toContain("Nothing was attempted");
    expect(r.error).not.toMatch(/read/);
  });
  it("a refusal naming what is missing answers GRANT_PERMISSION_MISSING; a dead end keeps its code", () => {
    const run = restDoorRefusal(
      "POST",
      "/capabilities/execute",
      AI_WITHOUT_MARKET
    );
    expect(fenceRefusalCode(run.missing)).toBe("GRANT_PERMISSION_MISSING");
    const unclassified = restDoorRefusal("GET", "/events", AI);
    expect(unclassified.missing).toBeUndefined();
    expect(fenceRefusalCode(unclassified.missing)).toBe(
      "GRANT_DOOR_UNSUPPORTED"
    );
    expect(fenceRefusalCode([])).toBe("GRANT_DOOR_UNSUPPORTED");
    expect(fenceRefusalCode(null)).toBe("GRANT_DOOR_UNSUPPORTED");
  });
  it("a refused read still says read", () => {
    expect(
      restDoorRefusal("GET", "/agent-skills/executable", DOC_ONLY).error
    ).toContain("does not let it read this");
  });
});

describe("trpcProcedureAllowed (S7: the Bearer tRPC door fences mutations)", () => {
  const FULL = key({ permissions: ["*"] });
  const STAR_ONE_WS = key({ permissions: ["*"], workspaceIds: ["w1"] });
  const GATED = "documents.patchDocument"; // (a) the gate bounds it
  const OWNER_WIDE = "services.register"; // (b)
  // A row still refused (class c/d), read from the table so the example
  // follows the W2 flips; once none is left, the unclassified path stands in.
  const REFUSED =
    Object.entries(TRPC_KEY_MUTATION_DOORS).find(
      ([, door]) => door.bound === "refused"
    )?.[0] ?? "entities.someOtherNewMutation";
  const UNCLASSIFIED = "entities.someNewMutation";

  it("queries: a scoped key only when seamed; an unfenced key always", () => {
    expect(trpcProcedureAllowed("query", "entities.getEntities", AI)).toBe(
      true
    );
    expect(trpcProcedureAllowed("query", "search.search", AI)).toBe(false);
    expect(trpcProcedureAllowed("query", "search.search", FULL)).toBe(true);
    // S1: a `*` pinned to a space is a scoped key.
    expect(trpcProcedureAllowed("query", "search.search", STAR_ONE_WS)).toBe(
      false
    );
  });

  it("a scoped key passes a GATED mutation and nothing else", () => {
    for (const grant of [AI, DOC_ONLY]) {
      expect(trpcProcedureAllowed("mutation", GATED, grant)).toBe(true);
      expect(trpcProcedureAllowed("mutation", OWNER_WIDE, grant)).toBe(false);
      expect(trpcProcedureAllowed("mutation", REFUSED, grant)).toBe(false);
      // Fail closed: a mutation nobody classified is refused.
      expect(trpcProcedureAllowed("mutation", UNCLASSIFIED, grant)).toBe(false);
    }
  });

  it("a deny-all key still reaches a GATED mutation (the gate denies it)", () => {
    const denyAll = key({ permissions: [] });
    expect(trpcProcedureAllowed("mutation", GATED, denyAll)).toBe(true);
    expect(trpcProcedureAllowed("mutation", REFUSED, denyAll)).toBe(false);
  });

  it("an unbounded `*` key passes every mutation, classified or not", () => {
    for (const path of [GATED, OWNER_WIDE, REFUSED, UNCLASSIFIED]) {
      expect(trpcProcedureAllowed("mutation", path, FULL)).toBe(true);
    }
  });

  it("a `*` pinned to a workspace is a scoped key: GATED only", () => {
    expect(trpcProcedureAllowed("mutation", GATED, STAR_ONE_WS)).toBe(true);
    expect(trpcProcedureAllowed("mutation", OWNER_WIDE, STAR_ONE_WS)).toBe(
      false
    );
    expect(trpcProcedureAllowed("mutation", REFUSED, STAR_ONE_WS)).toBe(false);
    expect(trpcProcedureAllowed("mutation", UNCLASSIFIED, STAR_ONE_WS)).toBe(
      false
    );
  });

  it("no grant (legacy key, session) passes everything, as before", () => {
    for (const path of [GATED, OWNER_WIDE, REFUSED, UNCLASSIFIED]) {
      expect(trpcProcedureAllowed("mutation", path, null)).toBe(true);
      expect(trpcProcedureAllowed("mutation", path, undefined)).toBe(true);
    }
    expect(trpcProcedureAllowed("query", "search.search", null)).toBe(true);
  });

  it("a subscription is judged like a write (fail closed)", () => {
    expect(trpcProcedureAllowed("subscription", "x.onEvent", AI)).toBe(false);
    expect(trpcProcedureAllowed("subscription", "x.onEvent", FULL)).toBe(true);
  });

  it("the ten (d) product-decision mutations are decided: GATED, bounded inside", () => {
    // Founder, 2026-10-20 (plan §2 D1–D5), applied in W2a (D2), W2b (D4) and
    // W2d (D1, D3, D5): each door bounds the key itself.
    for (const path of [
      "automations.createAutomation",
      "automations.updateAutomation",
      "automations.activateAutomation",
      "automations.triggerAutomation",
      "entities.attachFacet",
      "entities.updateFacet",
      "entities.detachFacet",
      "proposals.updateProposal",
      "channels.triggerAI",
      "observations.append",
    ]) {
      expect(TRPC_KEY_MUTATION_DOORS[path]?.bound, path).toBe("gated");
      expect(trpcProcedureAllowed("mutation", path, AI), path).toBe(true);
    }
  });

  it("names the refusal: owner-wide doors say so, the rest is unsupported", () => {
    expect(trpcRefusalMessage("mutation", OWNER_WIDE)).toBe(
      GRANT_OWNER_WIDE_UNSUPPORTED
    );
    expect(trpcRefusalMessage("mutation", REFUSED)).toBe(
      GRANT_WRITE_DOOR_UNSUPPORTED
    );
    expect(trpcRefusalMessage("mutation", UNCLASSIFIED)).toBe(
      GRANT_WRITE_DOOR_UNSUPPORTED
    );
    expect(trpcRefusalMessage("query", "search.search")).toBe(
      GRANT_DOOR_UNSUPPORTED
    );
  });
});

describe("connection status door (decision 3): the person's accounts, by a named read", () => {
  // An app's grant is always pinned to the spaces the person ticked.
  const app = (...permissions: string[]) =>
    key({ permissions, workspaceIds: ["w1"] });
  it.each([
    [["messaging.read"], true],
    [["messaging"], true],
    [["*"], true],
    [["entity.deal.create"], false], // any write in one space is not enough
    [["messaging.send"], false], // sending is not reading
    [[], false], // deny-all (a revoked or expired grant)
  ] as const)("a pinned key holding %j → %s", (permissions, ok) => {
    expect(
      restDoorAllowed("GET", "/messaging/accounts", app(...permissions))
    ).toBe(ok);
  });
  it("opens exactly that door, nothing beside it", () => {
    const READER = app("messaging.read");
    expect(restDoorAllowed("GET", "/messaging/accounts/", READER)).toBe(true);
    for (const path of [
      "/messaging/accounts/acc-1",
      "/messaging/conversations",
      "/messaging/service-config",
      "/connectors/providers",
      "/connectors/sync-status",
    ])
      expect(restDoorAllowed("GET", path, READER), path).toBe(false);
  });
});

describe("connector health doors (finding 67b6c332): the person's connections, by `tool.read`", () => {
  // An app's grant is always pinned to the spaces the person ticked; an agent's
  // AI preset holds `tool.read` (AI_READ_SUBJECTS).
  const pinned = (...permissions: string[]) =>
    key({ permissions, workspaceIds: ["w1"] });
  const DOORS = ["/connectors/sync-status", "/connectors/providers"] as const;
  it.each([
    [["tool.read"], true],
    [["tool"], true],
    [["*"], true],
    [["messaging.read"], false], // another person door's read
    [["entity.deal.create"], false], // any write in one space is not enough
    [[], false], // deny-all (a revoked or expired grant)
  ] as const)("a pinned key holding %j → %s", (permissions, ok) => {
    for (const path of DOORS)
      expect(restDoorAllowed("GET", path, pinned(...permissions)), path).toBe(
        ok
      );
  });
  it("opens exactly those two doors, nothing beside them", () => {
    const READER = pinned("tool.read");
    for (const path of DOORS)
      expect(restDoorAllowed("GET", `${path}/`, READER), path).toBe(true);
    for (const path of [
      "/connectors/broker-diagnostics", // pod admin only
      "/connectors/connections/google",
      "/connectors/connect",
      "/connectors/sync-status/extra",
    ])
      expect(restDoorAllowed("GET", path, READER), path).toBe(false);
  });
  it("opens no write: tool.read changes no connector write's verdict", () => {
    // The fence leaves a write to its gate, so a write door's verdict is not
    // "refused"; what this pins is that `tool.read` adds nothing to it: the
    // same verdict as a key holding only another door's read.
    const READER = pinned("tool.read");
    const OTHER = pinned("messaging.read");
    for (const [method, path] of [
      ["POST", "/connectors/connect"],
      ["POST", "/connectors/session"],
      ["POST", "/connectors/disconnect"],
      ["DELETE", "/connectors/connections/conn-1"],
    ] as const)
      expect(restDoorAllowed(method, path, READER), `${method} ${path}`).toBe(
        restDoorAllowed(method, path, OTHER)
      );
  });
});

describe("agent roster door: the person's agents, by a named read", () => {
  const app = (...permissions: string[]) =>
    key({ permissions, workspaceIds: ["w1"] });
  it.each([
    [["agent.read"], true],
    [["agent"], true],
    [["*"], true],
    [["entity.lead.update"], false], // a write in one space is not enough
    [["messaging.read"], false], // another person door's read
    [[], false], // deny-all (a revoked or expired grant)
  ] as const)("a pinned key holding %j → %s", (permissions, ok) => {
    expect(restDoorAllowed("GET", "/agent-users", app(...permissions))).toBe(
      ok
    );
  });
  it.each([
    [["agent.read"], true],
    [["entity.lead.update"], false],
    [["messaging.read"], false],
  ] as const)(
    "the person's assignment read: a pinned key holding %j → %s",
    (permissions, ok) => {
      expect(
        restDoorAllowed("GET", "/agent-users/assignments", app(...permissions))
      ).toBe(ok);
    }
  );
  it("opens the roster only, never an agent's own doors", () => {
    const READER = app("agent.read");
    expect(restDoorAllowed("GET", "/agent-users/", READER)).toBe(true);
    for (const path of [
      "/agent-users/7455fd94-e6bc-4da4-ad98-6a75e021634d",
      "/agent-users/7455fd94-e6bc-4da4-ad98-6a75e021634d/keys",
    ])
      expect(restDoorAllowed("GET", path, READER), path).toBe(false);
  });
});

describe("a computer's key reads what is installed (finding de33a075)", () => {
  // The key a computer gets at enrolment (`machine-connect.ts`): one scope,
  // no pin, the AI read-and-propose permissions.
  const COMPUTER = key({ permissions: aiDefaultCapabilities() });
  const PINNED = key({
    permissions: aiDefaultCapabilities(),
    workspaceIds: ["w1"],
  });
  const DOORS = ["/workspaces", "/workspaces/", "/installed", "/installed/"];
  it.each(DOORS)("GET %s is open to a computer's key", (path) => {
    expect(isFencedGrant(COMPUTER)).toBe(true);
    expect(restDoorAllowed("GET", path, COMPUTER)).toBe(true);
  });
  it.each(DOORS)(
    "GET %s stays refused to a pinned key: the route cannot narrow its list",
    (path) => {
      expect(restDoorAllowed("GET", path, PINNED)).toBe(false);
      expect(
        restDoorAllowed(
          "GET",
          path,
          key({ permissions: ["*"], workspaceIds: ["w1"] })
        )
      ).toBe(false);
    }
  );
  it.each(DOORS)(
    "GET %s fails closed for a deny-all key or a key missing a subject",
    (path) => {
      expect(restDoorAllowed("GET", path, key({ permissions: [] }))).toBe(
        false
      );
      expect(restDoorAllowed("GET", path, DOC_ONLY)).toBe(false);
    }
  );
  it("each door needs the subjects IT reads", () => {
    // The space list reads the template steps' proposals too.
    const entityAndProject = key({
      permissions: ["entity.read", "project.read"],
    });
    expect(restDoorAllowed("GET", "/workspaces", entityAndProject)).toBe(false);
    expect(
      restDoorAllowed(
        "GET",
        "/workspaces",
        key({ permissions: ["entity.read", "project.read", "proposal.read"] })
      )
    ).toBe(true);
    // One kind of entity is not every entity: a count over all of them.
    expect(
      restDoorAllowed(
        "GET",
        "/workspaces",
        key({
          permissions: ["entity.task.read", "project.read", "proposal.read"],
        })
      )
    ).toBe(false);
    // What is installed: every kind's table, not the space list's subjects.
    expect(
      restDoorAllowed(
        "GET",
        "/installed",
        key({ permissions: ["entity.read", "project.read", "proposal.read"] })
      )
    ).toBe(false);
  });
  it.each([
    "/package-updates",
    "/package-updates/",
    "/package-updates/brand-library",
  ])(
    "GET %s (the one 'has an update' verdict) is open to a computer's key, never to a pinned or deny-all key",
    (path) => {
      expect(restDoorAllowed("GET", path, COMPUTER)).toBe(true);
      expect(restDoorAllowed("GET", path, PINNED)).toBe(false);
      expect(restDoorAllowed("GET", path, key({ permissions: [] }))).toBe(
        false
      );
      expect(restDoorAllowed("GET", path, DOC_ONLY)).toBe(false);
    }
  );
  it("the package-updates read needs every kind it compares", () => {
    expect(
      restDoorAllowed(
        "GET",
        "/package-updates",
        key({ permissions: ["proposal.read", "view.read", "skill.read"] })
      )
    ).toBe(false);
  });
  it("opens the two lists only, never a space's own doors", () => {
    for (const path of [
      "/workspaces/11111111-1111-4111-8111-111111111111",
      "/workspaces/11111111-1111-4111-8111-111111111111/governance",
      "/workspaces/11111111-1111-4111-8111-111111111111/home",
      "/workspaces/11111111-1111-4111-8111-111111111111/digest",
    ])
      expect(restDoorAllowed("GET", path, COMPUTER), path).toBe(false);
  });
});

describe("the release door (finding 4d14ce47): an app reads Ship, narrowed", () => {
  // DevPlane's grant: pinned to Builder, as every app's.
  const app = (...permissions: string[]) =>
    key({ permissions, workspaceIds: ["builder"] });
  it.each([
    [["event.dev.read", "session.read"], true],
    [["event.read"], true], // every family, sessions withheld by the read
    [["event.dev.read"], true],
    [["session.read", "channel.read", "proposal.read"], false], // no event
    [["entity.read"], false],
    [[], false], // deny-all (a revoked or expired grant)
  ] as const)("a pinned key holding %j → %s", (permissions, ok) => {
    expect(restDoorAllowed("GET", "/work-release", app(...permissions))).toBe(
      ok
    );
    expect(
      mcpToolAllowed(
        toolDefinition("synap_get_work_release")?.access,
        app(...permissions)
      )
    ).toBe(ok);
  });

  it("the read: snapshots of the scope's spaces, sessions when read, holders never", () => {
    // The merge facts of the PRs its snapshots list (option B, 2 Dec 2026).
    expect(workReleaseReach(app("event.dev.read", "session.read"))).toEqual({
      full: false,
      snapshotSpaces: ["builder"],
      withheld: ["holders"],
      factsRead: "merge",
    });
    // A CI-only event read reaches no snapshot (they are `dev`), so no PR it
    // already sees: no fact either.
    expect(workReleaseReach(app("event.ci.read", "session.read"))).toEqual({
      full: false,
      snapshotSpaces: [],
      withheld: ["snapshots", "holders", "pullRequests"],
      factsRead: "none",
    });
    expect(workReleaseReach(app("event.dev.read")).withheld).toEqual([
      "sessions",
      "holders",
    ]);
    // A project or object pin names no event row: no snapshot.
    expect(
      workReleaseReach(key({ permissions: ["event.read"], projectIds: ["p1"] }))
        .snapshotSpaces
    ).toEqual([]);
    // Two pinned scopes: the union of their spaces.
    expect(
      workReleaseReach(
        key(
          { permissions: ["event.dev.read"], workspaceIds: ["a"] },
          { permissions: ["event.read"], workspaceIds: ["b"] }
        )
      ).snapshotSpaces
    ).toEqual(["a", "b"]);
    // A dev-event scope with no space pin reads every snapshot and every
    // recorded PR fact, but the key still does not read every subject
    // unbounded: holders stay withheld.
    expect(
      workReleaseReach(
        key(
          { permissions: ["event.dev.read"] },
          { permissions: ["session.read"], workspaceIds: ["a"] }
        )
      )
    ).toEqual({
      full: false,
      snapshotSpaces: "all",
      withheld: ["holders"],
      factsRead: "all",
    });
  });

  it("the PR facts of a pinned key: the merge facts of its snapshots' rows, never for a key that may write dev events", () => {
    // Session reach alone sees no snapshot row: no fact.
    expect(workReleaseReach(app("session.read", "channel.read"))).toMatchObject(
      {
        withheld: ["snapshots", "holders", "pullRequests"],
        factsRead: "none",
      }
    );
    // A key that may record a dev event could post a snapshot naming any PR:
    // withheld, whatever family or pin spells the create.
    for (const create of [
      app("event.dev.read", "event.dev.create"),
      app("event.dev.read", "event.create"),
      app("event.dev.read", "event"),
      key({ permissions: ["*"], workspaceIds: ["builder"] }),
      key(
        { permissions: ["event.dev.read"], workspaceIds: ["builder"] },
        { permissions: ["event.dev.create"], workspaceIds: ["elsewhere"] }
      ),
      key(
        { permissions: ["event.dev.read"], workspaceIds: ["builder"] },
        { permissions: ["event.create"], projectIds: ["p1"] }
      ),
    ]) {
      const reach = workReleaseReach(create);
      expect(reach.snapshotSpaces).toEqual(["builder"]);
      expect(reach.withheld).toContain("pullRequests");
      expect(reach.factsRead).toBe("none");
    }
    // A create of another family proves nothing about dev snapshots.
    expect(
      workReleaseReach(app("event.dev.read", "event.ci.create"))
    ).toMatchObject({
      withheld: ["sessions", "holders"],
      factsRead: "merge",
    });
    // Holders are never shared with a narrowed key, whatever it reads.
    for (const g of [
      app("event.dev.read", "session.read"),
      key({ permissions: ["event.dev.read", "session.read"] }),
    ]) {
      expect(workReleaseReach(g).withheld).toContain("holders");
    }
  });

  it("default-closed: every part of the read a pinned key does not reach is withheld", () => {
    const parts = Object.keys(WORK_RELEASE_SOURCE_STATES);
    expect(parts.length).toBeGreaterThanOrEqual(4); // non-vacuity
    // A key reaching nothing of the read: every part, derived from the keys.
    expect([...workReleaseReach(app("channel.read")).withheld].sort()).toEqual(
      [...parts].sort()
    );
    // Whatever a pinned key reads, no part is both read and withheld, and
    // every part outside `withheld` is one the grant demonstrably reaches.
    const reached = workReleaseReach(app("event.dev.read", "session.read"));
    const open = parts.filter(
      (p) => !reached.withheld.includes(p as WorkReleasePart)
    );
    expect(open.sort()).toEqual(["pullRequests", "sessions", "snapshots"]);
  });

  it("CONTROL: a person, a full key, or one reading every subject unbounded keeps the whole read", () => {
    const whole = {
      full: true,
      snapshotSpaces: "all",
      withheld: [],
      factsRead: "all",
    };
    expect(workReleaseReach(null)).toEqual(whole);
    expect(workReleaseReach(key({ permissions: ["*"] }))).toEqual(whole);
    expect(
      workReleaseReach(
        key({
          permissions: [
            "event.read",
            "session.read",
            "channel.read",
            "proposal.read",
          ],
        })
      )
    ).toEqual(whole);
  });
});

describe("owner-wide doors (webhooks)", () => {
  const FULL = key({ permissions: ["*"] });
  const STAR_ONE_WS = key({ permissions: ["*"], workspaceIds: ["w1"] });
  const STAR_ONE_PROJECT = key({ permissions: ["*"], projectIds: ["p1"] });
  it("unbounded = every scope `*` with no narrowing", () => {
    expect(isUnboundedFullAccess(FULL)).toBe(true);
    expect(isUnboundedFullAccess(STAR_ONE_WS)).toBe(false);
    expect(isUnboundedFullAccess(STAR_ONE_PROJECT)).toBe(false);
    expect(isUnboundedFullAccess(AI)).toBe(false);
    // S1: a pinned `*` is narrowed, so the scoped-key fence applies too.
    expect(isFencedGrant(STAR_ONE_WS)).toBe(true);
    expect(isFencedGrant(STAR_ONE_PROJECT)).toBe(true);
  });
  it.each([
    // S2/D7: a subscription is bound to its key and delivers by its grant.
    ["/webhooks", false],
    ["/webhooks/", false],
    ["/webhooks/abc", false],
    // The delivery log is still read by owner only.
    ["/webhooks/abc/deliveries", true],
    ["/webhooksx", false],
    ["/calendar/feed", true],
    ["/calendar/feed/rotate", true],
    // The credentialless .ics read skips auth — no grant ever reaches it.
    ["/calendar/feed/abcdef.ics", false],
    ["/agents/sync", true],
    ["/agents", false],
    ["/entities", false],
  ] as const)("%s is owner-wide → %s", (path, ownerWide) => {
    expect(ownerWideDoorAllowed(path, STAR_ONE_WS)).toBe(!ownerWide);
    expect(ownerWideDoorAllowed(path, DOC_ONLY)).toBe(!ownerWide);
    expect(ownerWideDoorAllowed(path, FULL)).toBe(true);
    // A signed-in session carries no grant.
    expect(ownerWideDoorAllowed(path, null)).toBe(true);
  });
});

describe("webhooks for a scoped key (S2/D7)", () => {
  const DOC_ONLY_WS = key({
    permissions: ["document.read"],
    workspaceIds: ["w1"],
  });
  it("may list its own subscriptions (a safe read) and create / delete (writes)", () => {
    expect(restDoorAllowed("GET", "/webhooks", DOC_ONLY_WS)).toBe(true);
    expect(restDoorAllowed("POST", "/webhooks", DOC_ONLY_WS)).toBe(true);
    expect(restDoorAllowed("DELETE", "/webhooks/abc", DOC_ONLY_WS)).toBe(true);
    expect(ownerWideDoorAllowed("/webhooks", DOC_ONLY_WS, "POST")).toBe(true);
  });
  it("still may not read the owner's delivery log", () => {
    expect(
      restDoorAllowed("GET", "/webhooks/abc/deliveries", DOC_ONLY_WS)
    ).toBe(false);
    expect(
      ownerWideDoorAllowed("/webhooks/abc/deliveries", DOC_ONLY_WS, "GET")
    ).toBe(false);
  });
});

// Channels wave (lane A): a person's channels and a channel's proposed
// messages are NARROWED doors — admitted for the subject an app asks for,
// pinned to its spaces or not; the route narrows its own answer.
describe("a person's channel doors", () => {
  const E = "11111111-1111-4111-8111-111111111111";
  const PINNED_CHANNEL = key({
    permissions: ["entity.*.read", "channel.read"],
    workspaceIds: ["w1"],
  });
  const PINNED_PROPOSAL = key({
    permissions: ["proposal.read"],
    workspaceIds: ["w1"],
  });
  it("GET /entities/:id/channels: admitted with channel.read, refused without", () => {
    expect(
      restDoorAllowed("GET", `/entities/${E}/channels`, PINNED_CHANNEL)
    ).toBe(true);
    expect(restDoorAllowed("GET", `/entities/${E}/channels`, DOC_ONLY)).toBe(
      false
    );
    expect(
      restDoorAllowed("GET", `/entities/${E}/channels`, PINNED_PROPOSAL)
    ).toBe(false);
  });
  it("GET /channels/:id/proposed-messages: admitted with proposal.read, refused without", () => {
    expect(
      restDoorAllowed(
        "GET",
        `/channels/${E}/proposed-messages`,
        PINNED_PROPOSAL
      )
    ).toBe(true);
    expect(
      restDoorAllowed("GET", `/channels/${E}/proposed-messages`, DOC_ONLY)
    ).toBe(false);
  });
  it("GET /channels/conversations: admitted with channel.read, refused without", () => {
    expect(
      restDoorAllowed("GET", "/channels/conversations", PINNED_CHANNEL)
    ).toBe(true);
    expect(restDoorAllowed("GET", "/channels/conversations", DOC_ONLY)).toBe(
      false
    );
    expect(
      restDoorAllowed("GET", "/channels/conversations", PINNED_PROPOSAL)
    ).toBe(false);
  });
  // A POST the fence does not declare a read passes on to its write gates, so
  // the refusals below are what prove the declaration matches the served
  // path (`route()` expands `:id` only; a `:personId` entry matched nothing).
  it("POST /channels/linkedin-reach/:personId: a declared read, admitted with channel.read, refused without", () => {
    const path = `/channels/linkedin-reach/${E}`;
    expect(restDoorAllowed("POST", path, PINNED_CHANNEL)).toBe(true);
    expect(restDoorAllowed("POST", path, DOC_ONLY)).toBe(false);
    expect(restDoorAllowed("POST", path, PINNED_PROPOSAL)).toBe(false);
  });
  it("only a uuid id is admitted", () => {
    expect(
      restDoorAllowed("GET", "/entities/not-a-uuid/channels", PINNED_CHANNEL)
    ).toBe(false);
  });
});

describe("read doors a scoped key met unclassified (findings 3122ba42, cce86e6b, 7da9c21f)", () => {
  // The key a computer or the CLI gets: one scope, no pin, AI read & propose.
  const COMPUTER = key({ permissions: aiDefaultCapabilities() });
  const PINNED = key({
    permissions: aiDefaultCapabilities(),
    workspaceIds: ["w1"],
  });
  const DENY_ALL = key({ permissions: [] });
  /** Aggregate doors: open to an unpinned key reading every subject. */
  const AGGREGATE: ReadonlyArray<readonly [string, readonly string[]]> = [
    [
      "/capabilities/catalog",
      ["tool.read", "skill.read", "link.read", "automation.read"],
    ],
    ["/memory", ["entity.read", "preference.read"]],
    ["/widget-definitions", ["widget.read"]],
  ];
  it.each(AGGREGATE)("GET %s is open to the computer's key", (path) => {
    expect(isFencedGrant(COMPUTER)).toBe(true);
    expect(restDoorAllowed("GET", path, COMPUTER)).toBe(true);
    expect(restDoorAllowed("GET", `${path}/`, COMPUTER)).toBe(true);
  });
  it.each(AGGREGATE)(
    "GET %s needs exactly the subjects it reads, unnarrowed",
    (path, subjects) => {
      expect(restDoorAllowed("GET", path, key({ permissions: subjects }))).toBe(
        true
      );
      // Each subject is load-bearing: drop one and the door closes.
      for (const missing of subjects)
        expect(
          restDoorAllowed(
            "GET",
            path,
            key({ permissions: subjects.filter((s) => s !== missing) })
          ),
          `${path} without ${missing}`
        ).toBe(false);
      // Never a blanket allow: no route narrows these lists to a pin.
      expect(restDoorAllowed("GET", path, PINNED)).toBe(false);
      expect(
        restDoorAllowed(
          "GET",
          path,
          key({ permissions: subjects, workspaceIds: ["w1"] })
        )
      ).toBe(false);
      expect(restDoorAllowed("GET", path, DENY_ALL)).toBe(false);
    }
  );
  // THE SCHEMA DOOR (founder decision D3): NARROWED like /flow. A pinned
  // key holding `entity.<kind>.read` is admitted (the route narrows it to
  // the space it names: discover-schema.pglite.test.ts); a key reading no
  // kind, or deny-all, is refused here. The computer's key (every kind,
  // unpinned) still passes and still gets the whole answer.
  it.each(["/discover", "/discover/"])(
    "GET %s: a pinned key reading a kind is admitted; one reading none is refused",
    (path) => {
      expect(restDoorAllowed("GET", path, COMPUTER)).toBe(true);
      expect(
        restDoorAllowed(
          "GET",
          path,
          key({ permissions: ["entity.note.read"], workspaceIds: ["w1"] })
        )
      ).toBe(true);
      expect(
        restDoorAllowed(
          "GET",
          path,
          key({ permissions: ["entity.read", "relation_def.read"] })
        )
      ).toBe(true);
      expect(
        restDoorAllowed(
          "GET",
          path,
          key({ permissions: ["session.read"], workspaceIds: ["w1"] })
        )
      ).toBe(false);
      expect(restDoorAllowed("GET", path, DOC_ONLY)).toBe(false);
      expect(restDoorAllowed("GET", path, DENY_ALL)).toBe(false);
    }
  );
  // The cells a pod app hosts (design b199a3a4, slice 4): the route reads
  // through the `widget` grant clause, so a key pinned to spaces is admitted
  // on `widget.read` and reads its spaces' cells
  // (cells.app-reads.pglite.test.ts).
  it.each(["/cells", "/cells/", "/cells/generated%3Ahealth", "/cells/x/"])(
    "GET %s: a pinned key with widget.read is admitted, without it refused",
    (path) => {
      expect(restDoorAllowed("GET", path, COMPUTER)).toBe(true);
      expect(
        restDoorAllowed(
          "GET",
          path,
          key({ permissions: ["widget.read"], workspaceIds: ["w1"] })
        )
      ).toBe(true);
      expect(
        restDoorAllowed(
          "GET",
          path,
          key({
            permissions: ["view.read", "entity.*.read"],
            workspaceIds: ["w1"],
          })
        )
      ).toBe(false);
      expect(restDoorAllowed("GET", path, DOC_ONLY)).toBe(false);
      expect(restDoorAllowed("GET", path, DENY_ALL)).toBe(false);
    }
  );
  it("GET /cells/:typeKey is one segment: a deeper path is not admitted", () => {
    expect(
      restDoorAllowed(
        "GET",
        "/cells/a/b",
        key({ permissions: ["widget.read"], workspaceIds: ["w1"] })
      )
    ).toBe(false);
  });
  it("GET /memory reads what POST /memory/search reads: one declaration", () => {
    for (const k of [COMPUTER, PINNED, DENY_ALL, DOC_ONLY])
      expect(restDoorAllowed("GET", "/memory", k)).toBe(
        restDoorAllowed("POST", "/memory/search", k)
      );
    // The other /memory routes stay owner-wide writes.
    expect(hubRouteClass("GET", "/memory")).toBe("read");
    expect(hubRouteClass("POST", "/memory")).toBe("owner-wide");
    expect(hubRouteClass("DELETE", `/memory/${U}`)).toBe("owner-wide");
  });
  const SKILL_DOORS = [
    "/agent-skills",
    "/agent-skills/by-slug/rules%2Fstart-here",
    "/agent-skills/by-slug/catalog",
    `/agent-skills/${U}`,
  ];
  it.each(SKILL_DOORS)(
    "GET %s loads a skill as MCP synap_load_skill does",
    (path) => {
      for (const k of [COMPUTER, PINNED, DENY_ALL, DOC_ONLY])
        expect(restDoorAllowed("GET", path, k), String(k)).toBe(
          mcpToolAllowed(toolDefinition("synap_load_skill")?.access, k)
        );
      expect(restDoorAllowed("GET", path, PINNED)).toBe(true);
      expect(restDoorAllowed("GET", path, DENY_ALL)).toBe(false);
    }
  );
  it("the skill doors open no deeper path; code skills only on skill.read (EXECUTABLE_SKILLS)", () => {
    for (const path of [
      "/agent-skills/by-slug/rules/start-here",
      "/agent-skills/not-a-uuid",
    ])
      expect(restDoorAllowed("GET", path, COMPUTER), path).toBe(false);
    // LOAD_SKILL (any live key) never opens the code skills: the same key
    // without skill.read is refused them (decision 88c51839 #1).
    const withoutSkill = aiDefaultCapabilities().filter(
      (p) => !p.startsWith("skill.")
    );
    // Non-vacuity: the AI preset does hold a skill permission to take away.
    expect(withoutSkill.length).toBeLessThan(aiDefaultCapabilities().length);
    const noSkillRead = key({ permissions: withoutSkill });
    for (const path of [
      "/agent-skills/executable",
      `/agent-skills/executable/${U}`,
    ]) {
      expect(restDoorAllowed("GET", path, COMPUTER), path).toBe(true);
      expect(restDoorAllowed("GET", path, noSkillRead), path).toBe(false);
    }
  });
  it("GET /import/units-job/:id: polled by a key that can start an import", () => {
    const path = `/import/units-job/${U}`;
    // The enqueue door checks `entity.<kind>.create`; a pinned key holds it in
    // its space, and the route reads only the submitter's own job.
    expect(restDoorAllowed("GET", path, COMPUTER)).toBe(true);
    expect(restDoorAllowed("GET", path, PINNED)).toBe(true);
    expect(
      restDoorAllowed("GET", path, key({ permissions: ["entity.note.create"] }))
    ).toBe(true);
    // Read-only or deny-all keys could not have enqueued one.
    expect(
      restDoorAllowed("GET", path, key({ permissions: ["entity.read"] }))
    ).toBe(false);
    expect(restDoorAllowed("GET", path, DOC_ONLY)).toBe(false);
    expect(restDoorAllowed("GET", path, DENY_ALL)).toBe(false);
    expect(
      restDoorAllowed("GET", "/import/units-job/not-a-uuid", COMPUTER)
    ).toBe(false);
  });
  it("GET /skills/system serves the image's static SKILL.md files to any key", () => {
    expect(restDoorAllowed("GET", "/skills/system", DENY_ALL)).toBe(true);
    expect(restDoorAllowed("GET", "/skills/system", PINNED)).toBe(true);
    // The pod's skill list is another door, still unclassified.
    expect(restDoorAllowed("GET", "/skills", COMPUTER)).toBe(false);
  });
});

describe("Raycast's REST twins of MCP read tools: one rule per reader", () => {
  // The live shape of the keys Raycast calls with: a computer's key and the
  // Raycast agent's key are both one unpinned scope, the AI permissions.
  const COMPUTER = key({ permissions: aiDefaultCapabilities() });
  const PINNED = key({
    permissions: aiDefaultCapabilities(),
    workspaceIds: ["w1"],
  });
  const DENY_ALL = key({ permissions: [] });
  /** Each Hub route and the MCP tool that calls the same reader. */
  const TWINS: ReadonlyArray<readonly [string, string, boolean]> = [
    ["/orient", "synap_orient", true],
    ["/profiles", "synap_list_profiles", true],
    ["/automations", "synap_list_automations", true],
    [`/threads/${U}/context`, "synap_get_thread_context", true],
    // GET-or-create, classified with the MCP write tools.
    ["/channels/personal", "synap_get_channel", false],
  ];

  it.each(TWINS)("GET %s is open to a computer's or agent's key", (path) => {
    expect(isFencedGrant(COMPUTER)).toBe(true);
    expect(restDoorAllowed("GET", path, COMPUTER)).toBe(true);
    expect(restDoorAllowed("GET", `${path}/`, COMPUTER)).toBe(true);
  });

  it.each(TWINS)("GET %s answers every key as MCP %s does", (path, tool) => {
    for (const g of [COMPUTER, PINNED, DENY_ALL, DOC_ONLY, AI])
      expect(restDoorAllowed("GET", path, g)).toBe(
        mcpToolAllowed(toolDefinition(tool)?.access, g)
      );
  });

  it.each(TWINS)(
    "GET %s stays refused to a pinned, deny-all or partial key",
    (path) => {
      expect(restDoorAllowed("GET", path, PINNED)).toBe(false);
      expect(restDoorAllowed("GET", path, DENY_ALL)).toBe(false);
      expect(restDoorAllowed("GET", path, DOC_ONLY)).toBe(false);
    }
  );

  it("each door needs the subjects IT reads", () => {
    // The lens map reads sessions and goals too, not only records.
    expect(
      restDoorAllowed(
        "GET",
        "/orient",
        key({ permissions: ["entity.read", "project.read", "proposal.read"] })
      )
    ).toBe(false);
    // One kind of record is not every kind.
    expect(
      restDoorAllowed(
        "GET",
        "/profiles",
        key({ permissions: ["entity.task.read"] })
      )
    ).toBe(false);
    // A thread's context names the records and documents it links.
    expect(
      restDoorAllowed(
        "GET",
        `/threads/${U}/context`,
        key({ permissions: ["channel.read"] })
      )
    ).toBe(false);
  });

  it("opens these routes only, never their siblings", () => {
    for (const path of [
      `/automations/${U}`,
      "/automations/schema",
      "/profiles/task/renderers",
      "/threads/not-a-uuid/context",
      "/property-defs",
      "/briefs",
    ])
      expect(restDoorAllowed("GET", path, COMPUTER), path).toBe(false);
  });
});

describe("a computer's waker poll: GET /computers/me/wakes", () => {
  // The key `machine-connect.ts` mints at the device flow: a `user_pat` held
  // by the computer, carrying the AI read & propose grant. It is fenced, so a
  // REFUSED door refused every real computer's waker (backend#909).
  const COMPUTER = key({ permissions: aiDefaultCapabilities() });
  it("the computer's own key passes the fence: the route admits only it", () => {
    expect(isFencedGrant(COMPUTER)).toBe(true);
    expect(restDoorAllowed("GET", "/computers/me/wakes", COMPUTER)).toBe(true);
    expect(restDoorAllowed("GET", "/computers/me/wakes/", COMPUTER)).toBe(true);
    expect(hubRouteClass("GET", "/computers/me/wakes")).toBe("read");
    // Its long-poll: the same caller, the same list.
    expect(restDoorAllowed("GET", "/computers/me/wakes/wait", COMPUTER)).toBe(
      true
    );
    expect(hubRouteClass("GET", "/computers/me/wakes/wait")).toBe("read");
  });
  it("opens the poll only, never a sibling", () => {
    expect(restDoorAllowed("GET", "/computers/me", COMPUTER)).toBe(false);
    expect(restDoorAllowed("GET", "/computers/me/wakes/x", COMPUTER)).toBe(
      false
    );
  });
});

describe("the needs-you door: an app reads what needs the person, narrowed", () => {
  // A pod app's grant: pinned to one space, as every app's.
  const app = (...permissions: string[]) =>
    key({ permissions, workspaceIds: ["space-a"] });
  it.each([
    [["session.read"], true],
    [["session.read", "proposal.read"], true],
    [["session.*"], true],
    [["proposal.read", "entity.read", "channel.read"], false], // no session
    [["session.update"], false], // a write is not a read
    [[], false], // deny-all (a revoked or expired grant)
  ] as const)(
    "Hub GET /needs-you, a pinned key holding %j → %s",
    (permissions, ok) => {
      expect(restDoorAllowed("GET", "/needs-you", app(...permissions))).toBe(
        ok
      );
    }
  );

  it("MCP synap_needs_you keeps its rule: every subject, unbounded", () => {
    expect(
      mcpToolAllowed(
        toolDefinition("synap_needs_you")?.access,
        app("session.read")
      )
    ).toBe(false);
    const all = key({
      permissions: [
        "session.read",
        "proposal.read",
        "channel.read",
        "entity.read",
      ],
    });
    expect(mcpToolAllowed(toolDefinition("synap_needs_you")?.access, all)).toBe(
      true
    );
    expect(restDoorAllowed("GET", "/needs-you", all)).toBe(true);
  });

  it("the paging params (fold, offset, detail) widen nothing: the fence reads the tool and the route, not their arguments", () => {
    // Paging reads through the SAME `signals.needsYou`, so the halves a
    // narrowed key does not read stay withheld on every page (pinned by
    // `intent-surfaces.needs-you.app-grant.pglite.test.ts`).
    const narrowed = app("session.read");
    expect(
      mcpToolAllowed(toolDefinition("synap_needs_you")?.access, narrowed)
    ).toBe(false);
    const all = key({
      permissions: [
        "session.read",
        "proposal.read",
        "channel.read",
        "entity.read",
      ],
    });
    expect(mcpToolAllowed(toolDefinition("synap_needs_you")?.access, all)).toBe(
      true
    );
  });

  it("the whole read: a person, a full key, a key reading every subject unbounded — never a pinned one", () => {
    expect(needsYouReadableWhole(null)).toBe(true);
    expect(needsYouReadableWhole(key({ permissions: ["*"] }))).toBe(true);
    expect(
      needsYouReadableWhole(
        key({
          permissions: [
            "session.read",
            "proposal.read",
            "channel.read",
            "entity.read",
          ],
        })
      )
    ).toBe(true);
    expect(
      needsYouReadableWhole(
        key({ permissions: ["*"], workspaceIds: ["space-a"] })
      )
    ).toBe(false);
    expect(needsYouReadableWhole(app("session.read", "proposal.read"))).toBe(
      false
    );
  });
});

describe("the work graph and timeline doors: an app reads them under its grant (D1)", () => {
  // A pod app: a pod-wide session read (unpinned), the rest pinned to a space.
  const app = (...permissions: string[]) =>
    key({ permissions, workspaceIds: ["space-a"] });
  const podWide = (...permissions: string[]) => key({ permissions });
  it.each([
    [app("session.read"), true],
    [podWide("session.read"), true],
    [podWide("session.read", "proposal.read", "agent.read"), true],
    [app("proposal.read", "entity.read", "channel.read"), false], // no session
    [app("session.update"), false], // a write is not a read
    [app(), false], // deny-all
  ] as const)(
    "Hub GET /focus-sessions/graph and /timeline, a key %# → %s",
    (grant, ok) => {
      expect(restDoorAllowed("GET", "/focus-sessions/graph", grant)).toBe(ok);
      expect(restDoorAllowed("GET", "/timeline", grant)).toBe(ok);
    }
  );

  it("MCP keeps the whole rule: a session-only key is refused there", () => {
    const narrow = podWide("session.read");
    expect(
      mcpToolAllowed(toolDefinition("synap_get_work_graph")?.access, narrow)
    ).toBe(false);
    expect(
      mcpToolAllowed(toolDefinition("synap_get_timeline")?.access, narrow)
    ).toBe(false);
  });

  it("whole for a person, a full key, a key reading every subject unbounded", () => {
    expect(workGraphReach(null)).toEqual({ whole: true });
    expect(workGraphReach(key({ permissions: ["*"] }))).toEqual({
      whole: true,
    });
    const every = key({
      permissions: [
        "session.read",
        "link.read",
        "proposal.read",
        "channel.read",
        "event.read",
        "automation.read",
        "entity.read",
        "track.read",
      ],
    });
    expect(workGraphReach(every)).toEqual({ whole: true });
    expect(
      timelineReach(
        key({
          permissions: [
            "track.read",
            "session.read",
            "event.read",
            "proposal.read",
          ],
        })
      )
    ).toEqual({ whole: true });
    expect(timelineReach(null)).toEqual({ whole: true });
  });

  it("narrowed for a pod app: the holder only with agent.read, never the goals", () => {
    expect(workGraphReach(podWide("session.read"))).toEqual({
      whole: false,
      holder: false,
      goals: false,
    });
    expect(workGraphReach(podWide("session.read", "agent.read"))).toEqual({
      whole: false,
      holder: true,
      goals: false,
    });
    // `*` pinned to a space reads every subject only there: still narrowed.
    expect(workGraphReach(app("*")).whole).toBe(false);
  });

  it("the timeline's decisions and room posts only with a read no pin narrows; runners with agent.read", () => {
    expect(timelineReach(podWide("session.read"))).toEqual({
      whole: false,
      decisions: false,
      roomPosts: false,
      runners: false,
    });
    expect(
      timelineReach(
        podWide("session.read", "proposal.read", "channel.read", "agent.read")
      )
    ).toEqual({
      whole: false,
      decisions: true,
      roomPosts: true,
      runners: true,
    });
    // Pinned to a space: the proposal and channel reads do not count; the
    // agent read is the person's own roster (any pin).
    expect(
      timelineReach(
        app("session.read", "proposal.read", "channel.read", "agent.read")
      )
    ).toEqual({
      whole: false,
      decisions: false,
      roomPosts: false,
      runners: true,
    });
  });
});

describe("a PROJECT pin is narrowed like a space pin (app-permission plan W1)", () => {
  const S = "11111111-1111-4111-8111-111111111111";
  const PERMS = [
    "session.read",
    "proposal.read",
    "channel.read",
    "view.read",
    "track.read",
    "project.read",
    "entity.read",
  ];
  const IN_PROJECT = key({ permissions: PERMS, projectIds: ["p1"] });
  const IN_SPACE = key({ permissions: PERMS, workspaceIds: ["w1"] });

  it.each([
    // Seamed list doors: the grant clause narrows each row (`projectReach`).
    ["GET", "/focus-sessions"],
    ["GET", "/proposals"],
    ["GET", "/views"],
    ["GET", "/channels"],
    ["GET", "/tracks"],
    ["GET", "/projects"],
    // A narrowed door: the row read through the grant-aware predicate.
    ["GET", `/focus-sessions/${S}`],
  ] as const)(
    "%s %s admits a project pin as it admits a space pin",
    (m, path) => {
      expect(restDoorAllowed(m, path, IN_SPACE)).toBe(true);
      expect(restDoorAllowed(m, path, IN_PROJECT)).toBe(true);
    }
  );

  it("an aggregate READS door refuses a project pin as it refuses a space pin", () => {
    for (const tool of ["synap_list_sessions", "synap_list_proposals"]) {
      expect(mcpToolAllowed(toolDefinition(tool)?.access, IN_SPACE)).toBe(
        false
      );
      expect(mcpToolAllowed(toolDefinition(tool)?.access, IN_PROJECT)).toBe(
        false
      );
    }
    // The seamed MCP lists pass both.
    for (const tool of ["synap_list_tracks", "synap_list_views"]) {
      expect(mcpToolAllowed(toolDefinition(tool)?.access, IN_SPACE)).toBe(true);
      expect(mcpToolAllowed(toolDefinition(tool)?.access, IN_PROJECT)).toBe(
        true
      );
    }
  });

  it("events stay fail-closed on a project pin (no project path)", () => {
    expect(
      workReleaseReach(
        key({ permissions: ["event.read", "session.read"], projectIds: ["p1"] })
      ).snapshotSpaces
    ).toEqual([]);
  });
});

describe("GET /renderers/host-modules: the renderer kit, full keys only", () => {
  it("is refused to every scoped key, however wide its reads", () => {
    for (const g of [
      AI,
      DOC_ONLY,
      key({ permissions: aiDefaultCapabilities() }),
      key({ permissions: ["entity.read", "widget.read", "document.read"] }),
      key({ permissions: [] }),
    ]) {
      expect(isFencedGrant(g)).toBe(true);
      expect(restDoorAllowed("GET", "/renderers/host-modules", g)).toBe(false);
      expect(restDoorAllowed("GET", "/renderers/host-modules/", g)).toBe(false);
    }
    expect(hubRouteClass("GET", "/renderers/host-modules")).toBe("read");
  });
});

describe("GET /status-of: the per-subject status door for a pinned key", () => {
  const PINNED = key({
    permissions: ["entity.read", "session.read"],
    workspaceIds: ["w1"],
  });
  const FULL = key({ permissions: ["*"] });
  const UNPINNED = key({ permissions: aiDefaultCapabilities() });
  const NO_ENTITY = key({
    permissions: ["session.read"],
    workspaceIds: ["w1"],
  });

  it("admits a space-pinned key holding entity.read, and not one without it", () => {
    expect(restDoorAllowed("GET", "/status-of", PINNED)).toBe(true);
    expect(restDoorAllowed("GET", "/status-of/", PINNED)).toBe(true);
    expect(restDoorAllowed("GET", "/status-of", NO_ENTITY)).toBe(false);
    expect(restDoorAllowed("GET", "/status-of", key({ permissions: [] }))).toBe(
      false
    );
  });

  it("GET /orient (statusOf rides it) stays refused to the pinned key", () => {
    expect(restDoorAllowed("GET", "/orient", PINNED)).toBe(false);
  });

  it("a full-access and an unpinned key keep their doors", () => {
    expect(restDoorAllowed("GET", "/status-of", FULL)).toBe(true);
    expect(restDoorAllowed("GET", "/status-of", UNPINNED)).toBe(true);
    expect(restDoorAllowed("GET", "/orient", UNPINNED)).toBe(true);
  });

  it("only a person, a full key or one reading every subject unbounded is answered whole", () => {
    expect(statusOfReach(null).whole).toBe(true);
    expect(statusOfReach(FULL as never).whole).toBe(true);
    expect(statusOfReach(PINNED as never).whole).toBe(false);
    expect(
      statusOfReach(
        key({
          permissions: [
            "entity.read",
            "session.read",
            "track.read",
            "proposal.read",
            "channel.read",
            "link.read",
            "event.read",
            "playbook.read",
            "project.read",
          ],
        }) as never
      ).whole
    ).toBe(true);
  });
});

describe("discoverGrantReach — what a fenced key reads of the schema in one space (D3)", () => {
  const app = (...scopes: Array<Record<string, unknown>>) =>
    ({ scopes, clientId: "an-app" }) as never;
  it("a scope pinned to the space: its kinds there, roles and relations only when granted", () => {
    const r = discoverGrantReach(
      app({
        permissions: ["entity.note.read", "entity.quote.read", "relation.read"],
        workspaceIds: ["w1"],
      }),
      "w1"
    );
    expect(r.reachesSpace).toBe(true);
    expect([...(r.kinds as Set<string>)].sort()).toEqual(["note", "quote"]);
    expect(r.roles).toBe(false);
    expect(r.relations).toBe(true);
  });
  it("another space: nothing reaches it", () => {
    const r = discoverGrantReach(
      app({ permissions: ["entity.note.read"], workspaceIds: ["w1"] }),
      "w2"
    );
    expect(r.reachesSpace).toBe(false);
    expect([...(r.kinds as Set<string>)]).toEqual([]);
    expect(r.relations).toBe(false);
  });
  it("S3: an app's pod-wide read never reaches a space by itself: only beside a spaces scope there, and at the base lens", () => {
    const g = app(
      { permissions: ["entity.note.read"], workspaceIds: ["w1"] },
      { permissions: ["entity.person.read"], workspaceIds: null }
    );
    const w2 = discoverGrantReach(g, "w2");
    expect(w2.reachesSpace).toBe(false);
    expect([...(w2.kinds as Set<string>)]).toEqual([]);
    const w1 = discoverGrantReach(g, "w1");
    expect(w1.reachesSpace).toBe(true);
    expect([...(w1.kinds as Set<string>)].sort()).toEqual(["note", "person"]);
    const base = discoverGrantReach(g, null);
    expect(base.reachesSpace).toBe(true);
    expect([...(base.kinds as Set<string>)]).toEqual(["person"]);
    // A pod-wide read alone: the base lens, never a space.
    const podOnly = app({
      permissions: ["entity.person.read"],
      workspaceIds: null,
    });
    expect(discoverGrantReach(podOnly, "w1").reachesSpace).toBe(false);
    expect(discoverGrantReach(podOnly, null).reachesSpace).toBe(true);
  });
  it("a spaces scope never counts at the base lens; an unbounded key's scope counts everywhere", () => {
    expect(
      discoverGrantReach(
        app({ permissions: ["entity.note.read"], workspaceIds: ["w1"] }),
        null
      ).reachesSpace
    ).toBe(false);
    const unbounded = key({ permissions: ["entity.note.read"] });
    expect(discoverGrantReach(unbounded, "w9").reachesSpace).toBe(true);
    expect(discoverGrantReach(unbounded, null).reachesSpace).toBe(true);
  });
  it("a kind readable in one space only is not read in the other", () => {
    const g = app(
      { permissions: ["entity.note.read"], workspaceIds: ["w1"] },
      { permissions: ["entity.quote.read"], workspaceIds: ["w2"] }
    );
    expect([...(discoverGrantReach(g, "w1").kinds as Set<string>)]).toEqual([
      "note",
    ]);
    expect([...(discoverGrantReach(g, "w2").kinds as Set<string>)]).toEqual([
      "quote",
    ]);
  });
  it("entity.read reads every kind; facet.read the roles; relation_def.read the vocabulary", () => {
    const r = discoverGrantReach(
      app({
        permissions: ["entity.read", "facet.read", "relation_def.read"],
        workspaceIds: ["w1"],
      }),
      "w1"
    );
    expect(r.kinds).toBe("all");
    expect(r.roles).toBe(true);
    expect(r.relations).toBe(true);
  });
  it("fails closed: a project or object pin, a deny-all scope, an empty space list reach no space", () => {
    for (const scope of [
      { permissions: ["entity.read"], projectIds: ["p1"] },
      { permissions: ["entity.read"], entityIds: ["e1"] },
      { permissions: [], workspaceIds: ["w1"] },
      { permissions: ["entity.read"], workspaceIds: [] },
    ]) {
      const r = discoverGrantReach(app(scope), "w1");
      expect(r.reachesSpace, JSON.stringify(scope)).toBe(false);
      expect(r.kinds, JSON.stringify(scope)).not.toBe("all");
    }
  });
});

describe("POST /frame/read: a room on channel.read (finding aaacfde6)", () => {
  const SPACE = "7c1d2e3f-4a5b-4c6d-8e7f-9a0b1c2d3e4f";
  const pinnedWith = (...permissions: string[]) =>
    key({ permissions, workspaceIds: [SPACE] });
  const allTen = key({
    permissions: FRAME_READ_FULL.map((s) => `${s}.read`),
  });

  it("a key pinned to a space that holds channel.read is admitted; without it, refused", () => {
    expect(
      restDoorAllowed("POST", "/frame/read", pinnedWith("channel.read"))
    ).toBe(true);
    expect(
      restDoorAllowed(
        "POST",
        "/frame/read",
        pinnedWith("channel.read", "proposal.read", "session.read")
      )
    ).toBe(true);
    expect(
      restDoorAllowed("POST", "/frame/read", pinnedWith("proposal.read"))
    ).toBe(false);
    expect(restDoorAllowed("POST", "/frame/read", DOC_ONLY)).toBe(false);
  });

  it("a key that reads all ten pod-wide, unpinned, passes as before", () => {
    expect(restDoorAllowed("POST", "/frame/read", allTen)).toBe(true);
    expect(frameReadsWhole(allTen)).toBe(true);
  });

  it("only a key reading all ten unbounded reads the whole floor; a pinned one does not", () => {
    expect(frameReadsWhole(pinnedWith("channel.read"))).toBe(false);
    // Pinned to a space, every subject: still a room caller (a pin never reads whole).
    expect(
      frameReadsWhole(
        key({
          permissions: FRAME_READ_FULL.map((s) => `${s}.read`),
          workspaceIds: [SPACE],
        })
      )
    ).toBe(false);
    // A person's own session or an unfenced key has no fence to pass.
    expect(frameReadsWhole(null)).toBe(true);
    expect(frameReadsWhole(key({ permissions: ["*"] }))).toBe(true);
  });

  it("frameRoomAdmission marks only a fenced, not-whole key on POST /frame/read (the room arm); every other caller is unmarked", () => {
    expect(
      frameRoomAdmission("POST", "/frame/read", pinnedWith("channel.read"))
    ).toBe(true);
    expect(frameRoomAdmission("POST", "/frame/read", allTen)).toBe(false);
    expect(frameRoomAdmission("POST", "/frame/read", null)).toBe(false);
    expect(
      frameRoomAdmission("POST", "/frame/read", key({ permissions: ["*"] }))
    ).toBe(false);
    expect(
      frameRoomAdmission("GET", "/frame/read", pinnedWith("channel.read"))
    ).toBe(false);
    expect(
      frameRoomAdmission("POST", "/entities", pinnedWith("channel.read"))
    ).toBe(false);
  });

  it("the refusal never tells a key that asked for a cell that channel.read opens it", () => {
    const refusal = restDoorRefusal(
      "POST",
      "/frame/read",
      pinnedWith("proposal.read")
    );
    expect(refusal.missing).toEqual(["channel.read"]);
    expect(refusal.error).toMatch(/room/);
    expect(refusal.error).toMatch(/cell, page or board is read as the person/);
  });
});
