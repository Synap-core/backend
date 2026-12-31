import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  APPROVAL_GROUP_MIN,
  AUTHORED_PREFIX,
  HOST_SEED_PREFIX,
  MACHINE_PREFIX,
  ORIGIN_KEYS,
  POSTURE_PREFIX,
  approvalAgentKey,
  approvalMatches,
  approvalOrigin,
  approvalRowCount,
  approvalSpaceKey,
  approvalTakeBack,
  approvalTitle,
  approvalToolKey,
  approvalToolName,
  filterValues,
  groupApprovals,
  toolNamesOf,
  type ApprovalRowLike,
} from "./approvals-model";
import { en, fr } from "../../app/(admin)/approvals/_lib/copy";

const HREFS = {
  settings: "/settings/review",
  agent: (id: string) => `/agents/${id}`,
  proposal: (id: string) => `/proposal/${id}`,
  playbook: (id: string) => `/processes/${id}`,
};

function row(over: Partial<ApprovalRowLike> = {}): ApprovalRowLike {
  return {
    id: "r1",
    principalKind: "agent",
    agentUserId: "ag-1",
    agentLabel: "Claude",
    principalClass: null,
    scopeKind: "workspace",
    workspaceId: "ws-1",
    targetKind: "capability",
    targetPattern: "apify_linkedin_profile",
    targetProfile: null,
    verdict: "auto",
    sourceProposalId: null,
    createdBy: "user:person-1",
    ...over,
  };
}

/** One row per origin, each built the way its writer stamps it. */
const BY_ORIGIN: Record<(typeof ORIGIN_KEYS)[number], ApprovalRowLike> = {
  request: row({ sourceProposalId: "pr-1" }),
  playbook: row({
    targetKind: "action",
    targetPattern: "playbook.run",
    targetSubjectId: "pb-1",
  }),
  "pod-default": row({
    principalKind: "any",
    agentUserId: null,
    scopeKind: "pod",
    workspaceId: null,
    targetKind: "action",
    targetPattern: "@reversible",
    createdBy: "user:person-1",
  }),
  posture: row({ createdBy: "system:settings-mirror:person-1" }),
  computer: row({ createdBy: "system:host-seed:rule-9" }),
  "tool-page": row({
    principalKind: "any",
    agentUserId: null,
    scopeKind: "pod",
    workspaceId: null,
  }),
  person: row(),
  pod: row({ createdBy: "system:governance-backfill" }),
  unknown: row({ createdBy: "3f2a-legacy-uuid" }),
};

describe("approvalOrigin: where a row came from, from what it carries", () => {
  it("names every origin from a row stamped the way its writer stamps it", () => {
    for (const key of ORIGIN_KEYS) {
      expect(approvalOrigin(BY_ORIGIN[key], HREFS).key, key).toBe(key);
    }
  });

  it("is a door to the thing it came from, when that thing has a page", () => {
    expect(approvalOrigin(BY_ORIGIN.request, HREFS).href).toBe(
      "/proposal/pr-1"
    );
    expect(approvalOrigin(BY_ORIGIN.playbook, HREFS).href).toBe(
      "/processes/pb-1"
    );
    expect(approvalOrigin(BY_ORIGIN.posture, HREFS).href).toBe("/agents/ag-1");
    expect(approvalOrigin(BY_ORIGIN["pod-default"], HREFS).href).toBe(
      "/settings/review"
    );
  });

  it("never calls an unmarked author a person (fails toward 'unknown')", () => {
    expect(approvalOrigin(row({ createdBy: "" }), HREFS).key).toBe("unknown");
  });

  it("reads the author prefixes the pod actually stamps (@synap/database)", () => {
    const provenance = readFileSync(
      new URL(
        "../../../../packages/database/src/utils/governance-rule-provenance.ts",
        import.meta.url
      ),
      "utf8"
    );
    const hostSeed = readFileSync(
      new URL(
        "../../../../packages/database/src/utils/host-seed.ts",
        import.meta.url
      ),
      "utf8"
    );
    expect(provenance).toContain(
      `AUTHORED_CREATED_BY_PREFIX = "${AUTHORED_PREFIX}"`
    );
    expect(provenance).toContain(
      `SETTINGS_MIRROR_CREATED_BY_PREFIX = "${POSTURE_PREFIX}"`
    );
    expect(provenance).toContain(
      `MACHINE_CREATED_BY_PREFIX = "${MACHINE_PREFIX}"`
    );
    expect(hostSeed).toContain(
      "HOST_SEED_CREATED_BY_PREFIX = `${MACHINE_CREATED_BY_PREFIX}host-seed:`"
    );
    expect(HOST_SEED_PREFIX).toBe(`${MACHINE_PREFIX}host-seed:`);
  });
});

describe("approvalTakeBack: every row can be taken back, where it is set", () => {
  it("every origin has a way back (a revoke, the place it is set, or its source)", () => {
    for (const key of ORIGIN_KEYS) {
      const back = approvalTakeBack(BY_ORIGIN[key], HREFS);
      expect(["revoke", "elsewhere", "with-source"], key).toContain(back.kind);
    }
  });

  it("a pod default is changed by its switch, never revoked alone", () => {
    expect(approvalTakeBack(BY_ORIGIN["pod-default"], HREFS)).toEqual({
      kind: "elsewhere",
      href: "/settings/review",
      where: "settings",
    });
  });

  it("a posture row is changed on the agent's page, where the posture is chosen", () => {
    expect(approvalTakeBack(BY_ORIGIN.posture, HREFS)).toEqual({
      kind: "elsewhere",
      href: "/agents/ag-1",
      where: "agent",
    });
  });

  it("a computer's copy goes with the approval it copies", () => {
    expect(approvalTakeBack(BY_ORIGIN.computer, HREFS)).toEqual({
      kind: "with-source",
      ruleId: "rule-9",
    });
  });

  it("a request's answer, a pre-approval and a person's own row are revoked here", () => {
    for (const key of ["request", "playbook", "person", "tool-page"] as const)
      expect(approvalTakeBack(BY_ORIGIN[key], HREFS).kind, key).toBe("revoke");
  });
});

describe("the one filter row: agent, tool, verdict, space", () => {
  const rows = [
    row({ id: "a" }),
    row({
      id: "b",
      principalKind: "any",
      agentUserId: null,
      scopeKind: "pod",
      workspaceId: null,
      verdict: "deny",
    }),
    row({
      id: "c",
      principalKind: "class",
      agentUserId: null,
      principalClass: "machine",
      targetKind: "action",
      targetPattern: "entity.create",
      verdict: "propose",
    }),
  ];

  it("keys each row by who, which tool and where", () => {
    expect(rows.map(approvalAgentKey)).toEqual([
      "ag-1",
      "any",
      "class:machine",
    ]);
    expect(rows.map(approvalToolKey)).toEqual([
      "apify_linkedin_profile",
      "apify_linkedin_profile",
      null,
    ]);
    expect(rows.map(approvalSpaceKey)).toEqual(["ws-1", "pod", "ws-1"]);
  });

  it("narrows by every chip at once", () => {
    const pick = (f: Partial<Parameters<typeof approvalMatches>[1]>) =>
      rows
        .filter((r) =>
          approvalMatches(r, {
            agent: null,
            tool: null,
            verdict: null,
            space: null,
            ...f,
          })
        )
        .map((r) => r.id);
    expect(pick({})).toEqual(["a", "b", "c"]);
    expect(pick({ agent: "any" })).toEqual(["b"]);
    expect(pick({ tool: "apify_linkedin_profile" })).toEqual(["a", "b"]);
    expect(pick({ verdict: "propose" })).toEqual(["c"]);
    expect(pick({ space: "pod" })).toEqual(["b"]);
    expect(pick({ space: "ws-1", verdict: "auto" })).toEqual(["a"]);
  });

  it("takes each filter's values from the rows, counted", () => {
    expect(
      filterValues(rows, approvalToolKey).map((v) => [v.id, v.count])
    ).toEqual([["apify_linkedin_profile", 2]]);
  });
});

describe("the page's words", () => {
  it("names every origin, in both languages", () => {
    for (const key of ORIGIN_KEYS) {
      expect(en[`origin.${key}`], key).toBeTruthy();
      expect(fr[`origin.${key}`], key).toBeTruthy();
    }
  });
});

describe("a tool is named by its words, never its raw id", () => {
  const CARDS = [
    {
      id: "cap-apify",
      name: "Apify",
      verbs: [
        { verbId: "apify_linkedin_profile", label: "Read a LinkedIn profile" },
        { verbId: "capture_social_post", label: "Capture a social post" },
      ],
    },
  ];
  const toolName = toolNamesOf(CARDS);
  /** A raw verb id or snake_case token in a title. */
  const RAW = /\b[a-z0-9]+(?:_[a-z0-9]+)+\b/;

  it("a tool rule's title is the catalog's label and its tool, with no raw id", () => {
    const title = approvalTitle(row(), { toolName });
    expect(title).toBe("Read a LinkedIn profile (Apify)");
    expect(title).not.toMatch(RAW);
  });

  it("a rule naming the capability itself reads its name", () => {
    expect(
      approvalTitle(row({ targetPattern: "cap-apify" }), { toolName })
    ).toBe("Apify");
  });

  it("an action the catalog does not hold still reads as words, never the id", () => {
    const name = approvalToolName("fr_company_lookup", toolNamesOf([]));
    expect(name).not.toMatch(RAW);
    expect(name).not.toContain("fr_company_lookup");
  });

  it("no capability row of the fixtures renders a raw id when a label exists", () => {
    for (const r of Object.values(BY_ORIGIN).filter(
      (r) => r.targetKind === "capability"
    )) {
      const title = approvalTitle(r, { toolName });
      expect(title, r.targetPattern).not.toMatch(RAW);
      expect(title, r.targetPattern).not.toContain(r.targetPattern);
    }
  });
});

describe("lane W3: the catalog's id-shaped labels, skill ids and member tool rows", () => {
  const RAW = /\b[a-z0-9]+(?:_[a-z0-9]+)+\b/;
  const CARDS = [
    {
      id: "cap-apify",
      name: "Apify",
      // The catalog labels most actions with their id (capability-registry).
      verbs: [
        {
          verbId: "apify_run_actor",
          label: "apify_run_actor",
          skillId: "skill-run",
        },
      ],
    },
  ];
  const toolName = toolNamesOf(CARDS, [
    { id: "cap-apify", members: [{ kind: "tool", id: "tool-row-apify" }] },
  ]);

  it("an action labelled with its id is named in words, with its tool", () => {
    const title = approvalTitle(row({ targetPattern: "apify_run_actor" }), {
      toolName,
    });
    expect(title).not.toMatch(RAW);
    expect(title).toMatch(/\(Apify\)$/);
  });

  it("a row naming the action's skill row id reads the same words", () => {
    expect(
      approvalTitle(row({ targetPattern: "skill-run" }), { toolName })
    ).toBe(
      approvalTitle(row({ targetPattern: "apify_run_actor" }), { toolName })
    );
  });

  it("a row naming a member tool row (made from a grant) reads the tool", () => {
    expect(
      approvalTitle(row({ targetPattern: "tool-row-apify" }), { toolName })
    ).toBe("Apify");
  });

  it("the Tool filter can hold a whole tool: the page's toolKey groups its actions", () => {
    const toolKey = (r: ApprovalRowLike) =>
      r.targetPattern === "apify_run_actor" ? "cap-apify" : approvalToolKey(r);
    const f = { agent: null, tool: "cap-apify", verdict: null, space: null };
    expect(
      approvalMatches(row({ targetPattern: "apify_run_actor" }), f, toolKey)
    ).toBe(true);
    // Without it, the filter matches the pattern itself (W2's behaviour).
    expect(approvalMatches(row({ targetPattern: "apify_run_actor" }), f)).toBe(
      false
    );
  });
});

describe("a document-edits exception (Add exception's action rule)", () => {
  it("is titled in words by the shared rule door, never the event key", () => {
    const title = approvalTitle(
      row({ targetKind: "action", targetPattern: "document.update" }),
      { toolName: () => null }
    );
    expect(title).toBe("Update Document");
  });
});

describe("groupApprovals: rows saying the same who · where · from fold into one", () => {
  // One agent's posture, written for every action: the 264 rows dogfooded.
  const posture = (i: number) =>
    row({
      id: `p${i}`,
      scopeKind: "pod",
      workspaceId: null,
      targetPattern: `action-${i}`,
      createdBy: "system:settings-mirror:person-1",
    });
  const kinds = (items: ReturnType<typeof groupApprovals>) =>
    items.map((i) => (i.kind === "row" ? i.row.id : i.rows.map((r) => r.id)));

  it("folds four or more, in place of the first, and keeps every row", () => {
    const rows = [
      row({ id: "a" }),
      posture(1),
      row({ id: "b", verdict: "deny" }),
      posture(2),
      posture(3),
      posture(4),
    ];
    const items = groupApprovals(rows, HREFS);
    expect(kinds(items)).toEqual(["a", ["p1", "p2", "p3", "p4"], "b"]);
    expect(approvalRowCount(items)).toBe(rows.length);
  });

  it("leaves fewer than four as rows", () => {
    const rows = Array.from({ length: APPROVAL_GROUP_MIN - 1 }, (_, i) =>
      posture(i)
    );
    expect(kinds(groupApprovals(rows, HREFS))).toEqual(["p0", "p1", "p2"]);
  });

  it("never folds rows whose line differs: another agent, place, verdict or origin", () => {
    const four = (over: Partial<ApprovalRowLike>, tag: string) =>
      Array.from({ length: 4 }, (_, i) => ({
        ...posture(i),
        id: `${tag}${i}`,
        ...over,
      }));
    const rows = [
      ...four({}, "p"),
      ...four({ agentUserId: "ag-2" }, "agent"),
      ...four({ scopeKind: "workspace", workspaceId: "ws-1" }, "space"),
      ...four({ verdict: "deny" }, "deny"),
      ...four({ createdBy: "user:person-1" }, "person"),
    ];
    const items = groupApprovals(rows, HREFS);
    expect(items).toHaveLength(5);
    expect(items.every((i) => i.kind === "group" && i.rows.length === 4)).toBe(
      true
    );
  });
});
