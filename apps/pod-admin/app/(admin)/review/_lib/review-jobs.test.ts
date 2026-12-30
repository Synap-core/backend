/**
 * The Requests page arranged by job (`review-jobs.ts`), on a queue shaped
 * like the real one (`review-queue.fixture.ts`): nothing is lost, nothing is
 * in two places, and one press per job adds up to the press for all.
 */
import { describe, expect, it } from "vitest";
import {
  groupingOf,
  jobGroups,
  jobScope,
  requestsOf,
  reviewProjectOf,
  reviewSections,
  type Grouping,
} from "./review-jobs";
import { requestSignals, type WaitingRequest } from "./request-signals";
import {
  reviewRows,
  type ProposalFacts,
  type ReviewSignal,
} from "./review-rows";
import {
  NOTES_JOB,
  PROJECT,
  question,
  realQuestions,
  realRequests,
  request,
  sessionId,
  signalsOf,
} from "./review-queue.fixture";

function page(requests: WaitingRequest[], others: ReviewSignal[] = []) {
  const facts = new Map(
    requests.map((r) => [
      r.id,
      { ...r, requestData: r.data } as unknown as ProposalFacts,
    ])
  );
  const rows = reviewRows(
    requestSignals([...others, ...signalsOf(requests)], requests, {
      cut: false,
    }),
    facts
  );
  return {
    rows,
    sections: reviewSections(rows),
    byId: new Map(requests.map((r) => [r.id, r])),
  };
}

const real = page(realRequests(), realQuestions());
const grouped = (by: Grouping) =>
  jobGroups(real.sections.ready, {
    by,
    requests: real.byId,
    projectNames: new Map([[PROJECT, "Spring catalogue"]]),
  });
const size = (groups: ReturnType<typeof grouped>) =>
  groups.reduce((n, g) => n + g.rows.length, 0);

describe("reviewSections", () => {
  it("puts every row in one section: 9 questions first, 99 ready, 135 that can wait", () => {
    expect(real.rows).toHaveLength(99 + 144);
    expect(real.sections.questions).toHaveLength(9);
    expect(real.sections.ready).toHaveLength(99);
    expect(real.sections.later).toHaveLength(135);
    expect(real.sections.alone).toHaveLength(0);
  });

  it("keeps out of the yes what is decided alone, and still shows it", () => {
    const { sections } = page([
      request(1),
      request(2, { class: "access" }),
      request(3, { viewerCanReview: false }),
    ]);
    expect(sections.ready.map((r) => r.title)).toEqual([
      expect.stringContaining("Item 1"),
    ]);
    expect(sections.alone.map((r) => r.hold)).toEqual([
      "access",
      "undecidable",
    ]);
  });
});

describe("jobGroups by job", () => {
  const groups = grouped("job");

  it("is one line per job, largest first, the jobs of one or two gathered last", () => {
    expect(groups[0]).toMatchObject({
      name: { kind: "session", title: NOTES_JOB },
      door: { kind: "session", id: sessionId(0) },
    });
    expect(groups[0]!.rows).toHaveLength(14);
    expect(groups.at(-1)!.name).toEqual({ kind: "small", jobs: 9 });
    expect(groups.at(-1)!.rows).toHaveLength(13);
    expect(groups).toHaveLength(13);
    expect(size(groups)).toBe(99);
  });

  it("leaves a single small job under its own name", () => {
    const one = page([
      ...[1, 2, 3].map((n) =>
        request(n, { sessionId: sessionId(1), sessionGoal: "Big" })
      ),
      request(4, { sessionId: sessionId(2), sessionGoal: "Small" }),
    ]);
    expect(
      jobGroups(one.sections.ready, { by: "job", requests: one.byId }).map(
        (g) => g.name
      )
    ).toEqual([
      { kind: "session", title: "Big" },
      { kind: "session", title: "Small" },
    ]);
  });

  it("files a request with no session under who asks", () => {
    const three = [1, 2, 3].map((n) =>
      request(n, { agentActorName: "Claude Code", agentUserId: "agent-1" })
    );
    const p = page(three);
    const [group] = jobGroups(p.sections.ready, {
      by: "job",
      requests: p.byId,
    });
    expect(group!.name).toMatchObject({ kind: "asker" });
    expect(group!.door).toBeNull();
    expect(group!.rows).toHaveLength(3);
  });

  it("reads a job's requests in its rows' order", () => {
    expect(
      requestsOf(groups[0]!.rows, real.byId).map((r) => r.id)
    ).toHaveLength(14);
  });
});

describe("jobGroups by project and by kind of change", () => {
  it("by project: the named project, then the 86 in none", () => {
    const groups = grouped("project");
    expect(groups.map((g) => [g.name, g.rows.length])).toEqual([
      [{ kind: "project", title: "Spring catalogue" }, 13],
      [{ kind: "no-project" }, 86],
    ]);
  });

  it("never names a project the person's own read does not hold", () => {
    const [first] = jobGroups(real.sections.ready, {
      by: "project",
      requests: real.byId,
      projectNames: new Map(),
    });
    expect(first).toMatchObject({
      name: { kind: "project", title: null },
      door: null,
    });
  });

  it("by kind: what is done to what, and every request in one of them", () => {
    const groups = grouped("kind");
    expect(groups.map((g) => [g.name, g.rows.length])).toEqual([
      [{ kind: "change", act: "change", object: "note" }, 84],
      [{ kind: "change", act: "create", object: "note" }, 14],
      [{ kind: "change", act: "remove", object: "note" }, 1],
    ]);
    expect(size(groups)).toBe(99);
  });
});

describe("jobScope", () => {
  it("counts what stays in the same job: its question and what is decided alone", () => {
    const mine = sessionId(5);
    const p = page(
      [
        ...[1, 2, 3].map((n) =>
          request(n, { sessionId: mine, sessionGoal: "Suppliers" })
        ),
        request(4, {
          sessionId: mine,
          sessionGoal: "Suppliers",
          class: "access",
        }),
      ],
      [
        question(1, {
          groupKey: `session:${mine}`,
          target: { kind: "session", id: mine },
        }),
        question(2),
      ]
    );
    const [group] = jobGroups(p.sections.ready, {
      by: "job",
      requests: p.byId,
    });
    expect(group!.rows).toHaveLength(3);
    expect(jobScope(group!, p.sections)).toHaveLength(5);
  });
});

describe("old addresses", () => {
  it("every grouping a link ever named opens the nearest one", () => {
    expect(groupingOf(null)).toBe("job");
    expect(groupingOf("package")).toBe("kind");
    expect(groupingOf("work")).toBe("job");
    expect(groupingOf("agent")).toBe("job");
    expect(groupingOf("time")).toBe("job");
    expect(groupingOf("project")).toBe("project");
    expect(groupingOf("toString")).toBe("job");
    expect(groupingOf(null, PROJECT)).toBe("project");
    expect(groupingOf("kind", PROJECT)).toBe("kind");
  });

  it("a project that is not an id narrows nothing", () => {
    expect(reviewProjectOf("nope")).toBeNull();
    expect(reviewProjectOf(PROJECT)).toBe(PROJECT);
  });
});
