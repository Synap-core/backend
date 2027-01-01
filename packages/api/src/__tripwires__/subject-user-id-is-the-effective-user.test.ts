import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { deriveProposalPrincipal } from "../routers/proposals/display.js";
import { stripComments } from "../../../../scripts/strip-comments.mjs";

/**
 * `proposals.subject_user_id` (0248) HAS TWO CONSUMERS AND THEY MUST NOT DRIFT.
 *
 * The column holds the EFFECTIVE USER of the principal that authored the row —
 * `apiKeys.linkedUserId ?? apiKeys.userId`, i.e. the same `ctx.userId` every
 * door already carries. One fact, two readings:
 *
 *   FLOOR     — "who reviews this?" When the value is an AGENT user id (a
 *               pod-wide agent acts as its own principal, `linkedUserId: null`),
 *               the reviewing human is that agent's `users.createdByUserId`. A
 *               raw `subjectUserId === viewerId` floor would hide the row from
 *               everybody: a proposal nobody can decide.
 *   PRINCIPAL — "did a human delegate this?" `deriveProposalPrincipal` below.
 *
 * The two readings only coexist because the WRITERS keep the linkage intact.
 * The tempting "fix" for the floor — stamping `users.createdByUserId` instead —
 * would make a global agent and a delegated agent byte-identical on the row and
 * silently destroy the principal reading. `automation-governance.ts` did
 * exactly that, which is what rendered "Scout · for Antoine" for a delegation
 * that never happened.
 *
 * So this file pins BOTH ends:
 *   1. BEHAVIOUR — the three principal outcomes, including the two that used to
 *      collapse into one.
 *   2. SOURCE — the doors that stamp `agentUserId` on a proposal row never
 *      derive `subjectUserId` from `createdByUserId`. (Source-scanned because
 *      these are DB doors; there is no local Postgres to run them against.)
 *
 * NOT IN SCOPE, deliberately: the recommender doors
 * (`recommend-tighten.ts`, `recommend-raise-ceiling.ts`) DO write `subjectUserId: agent.createdByUserId`
 * — correctly. They author meta-proposals ABOUT an agent and document that
 * `proposals.agentUserId` is null on those rows, so the principal reading never
 * fires and the value is already a human. The invariant is scoped to rows that
 * carry an agent ACTOR, which is the only place the two readings can disagree.
 */

const API_SRC = join(process.cwd(), "src");
const JOBS_SRC = join(process.cwd(), "..", "jobs", "src");

describe("PRINCIPAL reading — behaviour", () => {
  const resolveName = (id: string) =>
    ({ "human-1": "Antoine" })[id as "human-1"];

  it("no agent acted → no principal question to answer", () => {
    expect(
      deriveProposalPrincipal({
        agentUserId: null,
        subjectUserId: "human-1",
        resolveName,
      })
    ).toBeUndefined();
  });

  it("a POD-WIDE agent acted as ITSELF → global, and names NOBODY", () => {
    // THE FALSE-CLAIM CASE. The old derivation read the agent's
    // `createdByUserId` here and rendered "for Antoine" — a delegation the
    // human never made, asserted on the surface built to disprove it.
    expect(
      deriveProposalPrincipal({
        agentUserId: "agent-1",
        subjectUserId: "agent-1",
        resolveName,
      })
    ).toEqual({ kind: "global" });
  });

  it("a HUMAN-LINKED agent acted → delegated, and names the human", () => {
    expect(
      deriveProposalPrincipal({
        agentUserId: "agent-1",
        subjectUserId: "human-1",
        resolveName,
      })
    ).toEqual({ kind: "delegated", name: "Antoine" });
  });

  it("global and delegated are DISTINGUISHABLE (the point of the column)", () => {
    const global = deriveProposalPrincipal({
      agentUserId: "agent-1",
      subjectUserId: "agent-1",
      resolveName,
    });
    const delegated = deriveProposalPrincipal({
      agentUserId: "agent-1",
      subjectUserId: "human-1",
      resolveName,
    });
    expect(global?.kind).not.toBe(delegated?.kind);
  });

  it("a pre-0248 row is UNRESOLVED — a value, never a silent 'no'", () => {
    expect(
      deriveProposalPrincipal({
        agentUserId: "agent-1",
        subjectUserId: null,
        resolveName,
      })
    ).toEqual({ kind: "unresolved" });
  });

  it("delegated with an unreadable user row still says DELEGATED, unnamed", () => {
    expect(
      deriveProposalPrincipal({
        agentUserId: "agent-1",
        subjectUserId: "human-ghost",
        resolveName,
      })
    ).toEqual({ kind: "delegated" });
  });
});

describe("WRITER invariant — agent-actor doors pass the effective user", () => {
  /**
   * Every door that stamps BOTH `agentUserId` and `subjectUserId` on a proposal
   * row, and the expression each must pass. A door added here without being
   * added to the list is the drift this file exists to catch; the count is
   * pinned below so a silent removal reads RED too.
   */
  const AGENT_ACTOR_DOORS: Array<{
    file: string;
    src: string;
    /** The expression(s) the door legitimately stamps. */
    allowed: RegExp[];
  }> = [
    {
      file: "packages/api/src/utils/permission-check.ts",
      src: join(API_SRC, "utils", "permission-check.ts"),
      // `userId` here is the envelope's AccessContext user = effectiveUserId.
      allowed: [
        /subjectUserId:\s*userId\b/,
        /subjectUserId:\s*input\.userId\b/,
      ],
    },
    {
      file: "packages/api/src/utils/event-backed-proposal.ts",
      src: join(API_SRC, "utils", "event-backed-proposal.ts"),
      allowed: [/subjectUserId:\s*input\.userId\b/],
    },
    {
      file: "packages/jobs/src/utils/automation-governance.ts",
      src: join(JOBS_SRC, "utils", "automation-governance.ts"),
      // No request context in a job: the door's own RBAC ladder defines the
      // effective user as the owning agent's user id, so that is the fallback.
      // `ownerId` is the confused-deputy branch, where a HUMAN owns the
      // automation the agent's step runs inside.
      allowed: [
        /subjectUserId:\s*ownerId\b/,
        /subjectUserId\s*=\s*opts\.subjectUserId\s*\?\?\s*agentUserId\b/,
        /subjectUserId,/,
      ],
    },
  ];

  it("pins the door count so a removal is not silent", () => {
    expect(AGENT_ACTOR_DOORS).toHaveLength(3);
  });

  for (const door of AGENT_ACTOR_DOORS) {
    it(`${door.file}: never derives subjectUserId from createdByUserId`, () => {
      const src = readFileSync(door.src, "utf8");
      // The forbidden derivation, in any of the shapes it has taken:
      //   subjectUserId: x.createdByUserId
      //   subjectUserId = x?.createdByUserId ?? null
      const FORBIDDEN = /subjectUserId\s*[:=][^;\n]*\bcreatedByUserId\b/;
      const offending = src
        .split("\n")
        .map((line, i) => [i + 1, line] as const)
        .filter(([, line]) => FORBIDDEN.test(line));
      expect(
        offending,
        `${door.file}: \`createdByUserId\` is the ACCOUNTABILITY anchor — every ` +
          `agent has one — so stamping it makes a pod-wide agent look delegated. ` +
          `Pass the acting principal's effective user instead.`
      ).toEqual([]);
    });

    it(`${door.file}: every subjectUserId it stamps is an allowed expression`, () => {
      // Only real assignments, not prose: comments are blanked first.
      const src = stripComments(readFileSync(door.src, "utf8"), "ts");
      const stamps = src
        .split("\n")
        .map((line, i) => [i + 1, line.trim()] as const)
        .filter(([, line]) => /\bsubjectUserId\s*[:=]/.test(line));
      expect(stamps.length).toBeGreaterThan(0);
      const unexplained = stamps.filter(
        ([, line]) => !door.allowed.some((re) => re.test(line))
      );
      expect(
        unexplained,
        `${door.file}: a new subjectUserId writer must be reviewed against the ` +
          `column contract in @synap/database schema/proposals.ts, then listed here.`
      ).toEqual([]);
    });
  }
});

describe("PRINCIPAL is a LABEL, never a FILTER", () => {
  /**
   * The access predicates that decide WHO SEES / WHO MAY APPROVE key on
   * `users.createdByUserId`. None of them may narrow on `subjectUserId` alone:
   * the column is NULL on rows from before migration 0248, so a floor on it
   * would HIDE rows. Three exceptions, each named below with its exact forms: a
   * Library proposal, whose own request it is (an empty column falls to the
   * agent's creator), and a proposal in no space, where the subject is one
   * MORE person who may see it, so it can only show.
   */
  const FILTERS = [
    join(API_SRC, "utils", "proposal-visibility.ts"),
    join(API_SRC, "routers", "proposals", "review-authority.ts"),
  ].filter((p) => {
    try {
      readFileSync(p, "utf8");
      return true;
    } catch {
      return false;
    }
  });

  it("finds the visibility/authority modules it claims to guard", () => {
    // A path typo would make every assertion below vacuously pass.
    expect(FILTERS.length).toBe(2);
  });

  /**
   * The first exception (bfff06584, 2026-10-18): a LIBRARY proposal
   * (`targetType === "library"`) belongs to its subject alone, and so does
   * a message waiting to go out (`"messaging"`):
   * `isForeignLibraryProposal` reads `subjectUserId` — for those target types
   * only (`PERSONAL_TARGET_TYPES`), never as a general floor. Every line of a
   * filter module that names
   * `subjectUserId` must be one of these exact forms; anything else (a general
   * `subjectUserId === viewer` floor) fails here.
   */
  const LIBRARY_SUBJECT_FORMS = [
    /^\s*proposal: \{ targetType: string \| null; subjectUserId: string \| null \},$/,
    /^\s*isPersonalTarget\(proposal\.targetType\) && proposal\.subjectUserId !== userId$/,
    /^\s*subjectUserId: true,$/,
    /^\s*subjectUserId: proposals\.subjectUserId,$/,
    // The review ladder's personal rung (`personalOwnerOf`): it only admits.
    /^\s*subjectUserId\?: string \| null;$/,
    /^\s*\? \(row\.subjectUserId \?\? null\)$/,
  ];

  it("the Library exception forms still recognise their own lines", () => {
    expect(
      LIBRARY_SUBJECT_FORMS[1].test(
        "    isPersonalTarget(proposal.targetType) && proposal.subjectUserId !== userId"
      )
    ).toBe(true);
    expect(
      LIBRARY_SUBJECT_FORMS.some((f) =>
        f.test("  return proposal.subjectUserId === userId;")
      )
    ).toBe(false);
  });

  /**
   * The second exception (2026-12-26): a request in no space opens to whoever
   * it was made for (`isOwnRequest`; for the lists `unplacedRequestVisibleWhere`,
   * @synap/database). It can only SHOW: the subject is the last arm of an `||`
   * after `sourceId` and `createdBy`, so an empty column hides nothing. The arm
   * is matched with its neighbour, over the text: the same comparison alone or
   * after an `&&` is a floor, and stays refused.
   */
  const NO_SPACE_ARM =
    /proposal\.createdBy === userId \|\|\s+proposal\.subjectUserId === userId\s+\);\n\}/g;
  /**
   * The third exception (31 Dec 2026): whose own request it is, in the review
   * ladder (`requestPersonOf`). A row that names nobody falls to the agent's
   * creator, as before 0248, so an empty column hides nothing.
   */
  const WHOSE_REQUEST_FORMS = [
    /^\s*subjectUserId\?: string \| null;$/,
    /^\s*\| "subjectUserId"$/,
    /^\s*row: Pick<ReviewedProposal, "subjectUserId"(?: \| "agentUserId" \| "data")?>,$/,
    /^\s*return own && row\.subjectUserId && row\.subjectUserId !== userId$/,
    /^\s*\? row\.subjectUserId$/,
    /^\s*if \(!row\.subjectUserId\) return null;$/,
    /^\s*return row\.subjectUserId === userId$/,
    /^\s*: \(persons\.get\(row\.subjectUserId\) \?\? null\);$/,
    /^\s*subjectUserId: proposal\.subjectUserId,$/,
    // A re-target asks whether the person it is for may file there too; an
    // older row falls to who wrote it.
    /^\s*subjectUserId: string \| null;$/,
    /^\s*const named = proposal\.subjectUserId \?\? proposal\.createdBy;$/,
    // The send an automation planned is its owner's alone. The pod writes who
    // that is when the run files it, so a row that names nobody is nobody's.
    /^\s*return proposal\.subjectUserId === userId && !facts\.viewerIsAgent$/,
    /^\s*subjectUserId: r\.subjectUserId,$/,
  ];
  const NO_SPACE_FIELDS = /^\s*"sourceId" \| "createdBy" \| "subjectUserId"$/;

  /** The lines that name `subjectUserId` outside the three exceptions. */
  const unexplainedLines = (src: string): string[] =>
    src
      .replace(NO_SPACE_ARM, "")
      .split("\n")
      .filter((line) => /subjectUserId/.test(line))
      .filter(
        (line) =>
          ![
            ...LIBRARY_SUBJECT_FORMS,
            NO_SPACE_FIELDS,
            ...WHOSE_REQUEST_FORMS,
          ].some((f) => f.test(line))
      );

  it("the no-space arm stands once, in isOwnRequest, and in no other module", () => {
    const [visibility, authority] = FILTERS.map((path) =>
      stripComments(readFileSync(path, "utf8"), "ts")
    );
    expect(visibility!.match(NO_SPACE_ARM)).toHaveLength(1);
    expect(authority!.match(NO_SPACE_ARM)).toBeNull();
    const own = visibility!.slice(
      visibility!.indexOf("function isOwnRequest(")
    );
    expect(own.slice(0, own.indexOf("\n}") + 2)).toMatch(NO_SPACE_ARM);
  });

  it.each([
    ["alone", "  return proposal.subjectUserId === userId;"],
    [
      "after an &&",
      "  return (\n    proposal.createdBy === userId &&\n    proposal.subjectUserId === userId\n  );\n}",
    ],
    ["as a refusal", "  if (proposal.subjectUserId !== userId) throw denied;"],
  ])("a floor on the subject stays refused: %s", (_how, code) => {
    expect(unexplainedLines(code)).toHaveLength(1);
  });

  it("a request's person is read for a move once, where it is moved", () => {
    const [visibility, authority] = FILTERS.map((path) =>
      stripComments(readFileSync(path, "utf8"), "ts")
    );
    const named = /const named = proposal\.subjectUserId \?\? /g;
    expect(visibility!.match(named)).toBeNull();
    expect(authority!.match(named)).toHaveLength(1);
    const before = authority!.slice(0, authority!.search(named));
    expect(before.slice(before.lastIndexOf("\nexport "))).toMatch(
      /^\nexport async function assertCanRetargetProposalDestination\(/
    );
  });

  // The behaviour itself: `requests-in-no-space.pglite.test.ts`, "in a space,
  // its maker is not enough".
  it("isOwnRequest is asked only where the proposal lies in no space", () => {
    const src = stripComments(readFileSync(FILTERS[0]!, "utf8"), "ts");
    const calls = [...src.matchAll(/(?<!function )\bisOwnRequest\(/g)];
    expect(calls).toHaveLength(2);
    for (const call of calls) {
      // In the same function, the branch for a proposal in a space comes
      // first, and leaves.
      const before = src.slice(0, call.index);
      const branch = Math.max(
        before.lastIndexOf("if (proposal.workspaceId) {"),
        before.lastIndexOf("if (r.workspaceId) {")
      );
      expect(branch).toBeGreaterThan(before.lastIndexOf("\nexport "));
      expect(before.slice(branch)).toMatch(
        /\n\s+(?:return|continue);\n\s+\}\n/
      );
    }
  });

  for (const path of FILTERS) {
    it(`${path.split("/").slice(-1)[0]}: names subjectUserId only in the three exceptions`, () => {
      expect(
        unexplainedLines(stripComments(readFileSync(path, "utf8"), "ts"))
      ).toEqual([]);
    });
  }
});
