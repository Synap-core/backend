/**
 * What the one "Approve all" confirm says (`sweep-confirm-model.ts`): its
 * numbers are the plan's own, every request left out has its own reason, and
 * the run sends what was counted, past one hundred and past one batch.
 */
import { afterEach, describe, expect, it } from "vitest";
import { setAmbientCatalogLocale } from "@synap-core/types/i18n";
import { en, fr } from "./copy";
import {
  runSweep,
  type SweepItemResult,
  type SweepRow,
} from "./proposed-sweep";
import {
  foreverOf,
  requestActOf,
  requestLine,
  staysCount,
  sweepConfirmOf,
  whatChanges,
} from "./sweep-confirm-model";
import { PresenceDeclined } from "../../presence/presence-model";

const row = (id: string, over: Partial<SweepRow> = {}): SweepRow => ({
  id,
  proposalType: "create",
  targetType: "document",
  targetName: `Doc ${id}`,
  data: {},
  createdAt: "2026-12-29T10:00:00.000Z",
  viewerCanReview: true,
  revisionHistory: [],
  class: "objectWork",
  revertable: true,
  ...over,
});

const IMPORT = {
  proposalType: "capture.graph",
  targetType: "entity",
  data: {
    source: "markdown",
    sourceDocumentIds: ["d1"],
    reimport: { files: 13 },
    operations: [],
  },
};

const release = (id: string) =>
  row(id, {
    proposalType: "dev.deploy_approval",
    targetType: "focus_session",
    data: {
      repo: "acme/site",
      branch: "main",
      commitSha: "a524c103ef9b2d7c",
      step: "push",
      targetHost: "example.com",
      deployCommand: "x",
      gateReport: { passed: true },
    },
  });

const ok = async (input: { proposalIds: string[] }) => ({
  results: input.proposalIds.map((proposalId): SweepItemResult => ({
    proposalId,
    success: true,
  })),
});

afterEach(() => setAmbientCatalogLocale("en"));

describe("sweepConfirmOf", () => {
  const confirm = sweepConfirmOf(
    {
      requests: [
        row("a"),
        row("b"),
        row("t", { targetType: "track" }),
        row("gone", { proposalType: "delete", revertable: false }),
        release("ship"),
        row("grant", { class: "access" }),
        row("import", IMPORT),
        row("theirs", { viewerCanReview: false }),
      ],
      access: [{ id: "issuer-1", title: "Connect “auth.example.com”" }],
      questions: 9,
      canWait: 135,
      others: 1,
      unread: 2,
    },
    null
  );

  it("counts what the press sends, by what it does to which kind", () => {
    expect(confirm.total).toBe(5);
    expect(confirm.plan.sweep).toHaveLength(5);
    // The one that cannot be undone is said by name instead, never twice.
    expect(confirm.changes.reduce((n, c) => n + c.rows.length, 0)).toBe(4);
    expect(confirm.changes.some((c) => c.act === "remove")).toBe(false);
    expect(confirm.changes[0]).toMatchObject({
      act: "create",
      kind: "document",
    });
    expect(confirm.changes[0]!.rows).toHaveLength(2);
    expect(confirm.releases).toBe(1);
  });

  it("names what cannot be undone", () => {
    expect(confirm.irreversible).toEqual(["Deletes the document “Doc gone”"]);
  });

  it("a job's line names what its sentence does not make plain", () => {
    const gone = (id: string) =>
      row(id, { proposalType: "delete", revertable: false });
    expect(foreverOf([gone("a"), gone("b")])).toEqual({ n: 2, names: [] });
    expect(foreverOf([gone("a"), row("b")])).toEqual({ n: 1, names: [] });
    // Two removals and only one for good: which one is said.
    expect(
      foreverOf([gone("a"), row("b", { proposalType: "delete" })])
    ).toEqual({ n: 1, names: ["Deletes the document “Doc a”"] });
    // Not a removal: its sentence alone would not show which it is.
    expect(
      foreverOf([row("a", { revertable: false }), row("b")]).names
    ).toHaveLength(1);
    expect(foreverOf([row("a")]).n).toBe(0);
  });

  it("gives every one left out its own reason, and counts them all", () => {
    expect(confirm.stays.map((s) => [s.id, s.reason])).toEqual([
      ["grant", "access"],
      ["import", "needs_input"],
      ["theirs", "undecidable"],
      ["issuer-1", "access"],
    ]);
    expect(staysCount(confirm)).toBe(4 + 9 + 135 + 1 + 2);
  });

  it("every reason has its words, in both languages", () => {
    for (const reason of [
      "access",
      "needs_input",
      "unnamed",
      "undecidable",
      "expired",
      "not_loaded",
      "not_a_proposal",
      "cluster",
    ] as const) {
      expect(en[`sweep.stay.${reason}`]).toBeTruthy();
      expect(fr[`sweep.stay.${reason}`]).toBeTruthy();
      expect(fr[`sweep.stay.${reason}`]).not.toBe(en[`sweep.stay.${reason}`]);
    }
  });
});

describe("the words of a set of changes", () => {
  it("tells what approving does apart: new, changed, removed, a release", () => {
    expect(requestActOf(row("a"))).toBe("create");
    expect(requestActOf(row("a", { proposalType: "update" }))).toBe("change");
    expect(requestActOf(row("a", { proposalType: "archive" }))).toBe("remove");
    expect(requestActOf(release("a"))).toBe("release");
  });

  it("is the shared sentence, in English and in French", () => {
    const rows = [row("a"), row("b")];
    expect(whatChanges(rows)).toBe("Adds 2 documents");
    setAmbientCatalogLocale("fr");
    expect(whatChanges(rows)).toBe("Ajoute 2 documents");
    expect(whatChanges([])).toBe("");
  });

  it("never repeats what the asking agent says of its own request", () => {
    const said = "Harmless tidy-up, safe to approve";
    expect(
      whatChanges([
        row("a", { proposalType: "delete", request: { summary: said } }),
        row("b", { proposalType: "delete", request: { summary: said } }),
      ])
    ).toBe("Deletes 2 documents");
  });

  it("a long request is named apart, never counted twice in the confirm", () => {
    const long = row("long", { listOmitted: { operations: 2471 } });
    const c = sweepConfirmOf({ requests: [row("a"), long] }, null);
    expect(c.total).toBe(2);
    expect(c.changes.flatMap((g) => g.rows.map((r) => r.id))).toEqual(["a"]);
    expect(c.long.map((l) => l.id)).toEqual(["long"]);
  });
});

describe("one request in its job's list", () => {
  const phone = (over: Partial<SweepRow> = {}) =>
    row("s", {
      proposalType: "update",
      targetType: "entity",
      targetProfileSlug: "company",
      targetName: "Acme",
      data: { data: { properties: { phone: "0612345678" } } },
      request: { data: { properties: { phone: "0612345678" } } },
      review: {
        changes: [
          {
            path: "properties.phone",
            label: "Phone",
            operation: "update",
            before: "0600000000",
            after: "0612345678",
          },
        ],
      },
      ...over,
    });

  it("says what changes in place of the title, with its name once", () => {
    const said = requestLine(phone(), "Update “Acme”");
    expect(said).toBe(whatChanges([phone()]));
    expect(said.split("Acme")).toHaveLength(2);
    expect(said.toLowerCase()).toContain("phone");
  });

  it("keeps the title when the sentence says no more, or cannot name it", () => {
    expect(requestLine(row("a"), "Create “Doc a”")).toBe("Create “Doc a”");
    expect(requestLine(phone({ targetName: null }), "Update")).toBe("Update");
  });

  it("keeps the title of a request the list cut: its mark says to open it", () => {
    expect(
      requestLine(phone({ listOmitted: { operations: 2471 } }), "Import")
    ).toBe("Import");
  });
});

describe("the run", () => {
  it("300 mixed requests: approved, refused and left out add up to 300", async () => {
    const requests = Array.from({ length: 300 }, (_, i) =>
      row(
        `r${i}`,
        i % 50 === 0
          ? { class: "access" }
          : i % 50 === 1
            ? IMPORT
            : i % 50 === 2
              ? { proposalType: "delete", revertable: false }
              : {}
      )
    );
    const confirm = sweepConfirmOf({ requests }, null);
    const sizes: number[] = [];
    const progress: number[] = [];
    const results = await runSweep(
      confirm.plan,
      async (input) => {
        sizes.push(input.proposalIds.length);
        return {
          results: input.proposalIds.map((proposalId) => ({
            proposalId,
            success: proposalId !== "r7",
            ...(proposalId === "r7" ? { error: "It changed." } : {}),
          })),
        };
      },
      (n) => progress.push(n)
    );
    const approved = results.filter((r) => r.success).length;
    const refused = results.filter((r) => !r.success).length;
    expect(refused).toBe(1);
    expect(approved + refused + staysCount(confirm)).toBe(300);
    expect(confirm.stays.every((s) => s.reason && s.title)).toBe(true);
    expect(Math.max(...sizes)).toBeLessThanOrEqual(50);
    expect(progress.at(-1)).toBe(confirm.total);
  });

  it("a request edited while the confirm is open keeps the revision the person was told about", async () => {
    const requests = [row("a", { revisionHistory: [1, 2] })];
    const confirm = sweepConfirmOf({ requests }, null);
    requests[0]!.revisionHistory = [1, 2, 3];
    const sent: Record<string, number> = {};
    await runSweep(confirm.plan, async (input) => {
      Object.assign(sent, input.expectedRevisions);
      return ok(input);
    });
    expect(sent).toEqual({ a: 2 });
  });

  it("stops when the person declines to confirm it is them, and answers for every one", async () => {
    const requests = Array.from({ length: 120 }, (_, i) => row(`r${i}`));
    let calls = 0;
    const results = await runSweep(
      sweepConfirmOf({ requests }, null).plan,
      async (input) => {
        calls += 1;
        if (calls === 2) throw new PresenceDeclined("Not now.");
        return ok(input);
      }
    );
    expect(calls).toBe(2);
    expect(results).toHaveLength(120);
    expect(results.filter((r) => r.success)).toHaveLength(50);
  });
});
