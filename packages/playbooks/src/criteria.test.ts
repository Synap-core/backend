/**
 * `readCriteria` / `collectPlaybookCriteria` — the tolerant readers of a
 * criteria bag. Malformed entries are DROPPED, never thrown on; keys stay unique.
 */

import { describe, it, expect } from "vitest";
import {
  collectPlaybookCriteria,
  criteriaOverflow,
  MAX_SESSION_CRITERIA,
  MAX_STORED_SESSION_CRITERIA,
  mergeCriteria,
  readCriteria,
  resolveStageGate,
} from "./index.js";

const ok = {
  key: "tsc",
  statement: "Typecheck passes",
  check: { kind: "evidence", evidenceKey: "tsc" },
};

describe("readCriteria", () => {
  it("a non-array reads as no criteria", () => {
    for (const bad of [null, undefined, {}, "x", 3])
      expect(readCriteria(bad)).toEqual([]);
  });

  it("drops malformed entries instead of throwing", () => {
    const out = readCriteria([
      ok,
      null,
      "string",
      { statement: "no key", check: { kind: "judge" } },
      { key: "nostmt", check: { kind: "judge" } },
      { key: "badkind", statement: "x", check: { kind: "vibes" } },
      { key: "nocheck", statement: "x" },
    ]);
    expect(out.map((c) => c.key)).toEqual(["tsc"]);
  });

  it("keeps the first of a duplicate key", () => {
    const out = readCriteria([ok, { ...ok, statement: "second" }]);
    expect(out).toHaveLength(1);
    expect(out[0]!.statement).toBe("Typecheck passes");
  });

  it("truncates at MAX_STORED_SESSION_CRITERIA, the largest list a door stores", () => {
    const many = Array.from(
      { length: MAX_STORED_SESSION_CRITERIA + 3 },
      (_, i) => ({ ...ok, key: `k${i}` })
    );
    expect(readCriteria(many)).toHaveLength(MAX_STORED_SESSION_CRITERIA);
  });

  // Findings ff3e5706, 466ea662: a playbook's 12 used to fill the session's 12,
  // and a reader cut whatever came after — the playbook's last criteria.
  it("keeps a full playbook's criteria AND the session's own", () => {
    const own = [0, 1, 2].map((i) => ({ ...ok, key: `own${i}` }));
    const playbook = Array.from({ length: MAX_SESSION_CRITERIA }, (_, i) => ({
      ...ok,
      key: `pb${i}`,
    }));
    const read = readCriteria(mergeCriteria(own as never, playbook as never));
    expect(read).toHaveLength(MAX_SESSION_CRITERIA + 3);
    expect(read.at(-1)!.key).toBe(`pb${MAX_SESSION_CRITERIA - 1}`);
  });

  it("keeps required:false and drops non-string optional fields", () => {
    const [c] = readCriteria([
      { ...ok, required: false, check: { kind: "judge", hint: 7 } },
    ]);
    expect(c).toEqual({
      key: "tsc",
      statement: "Typecheck passes",
      required: false,
      check: { kind: "judge" },
    });
  });

  // The reader REBUILDS each criterion from the keys it knows: a field it has
  // not learned is dropped on every read, silently. R5 (`checkKind`) and R7
  // (`about`) must survive the round trip — for goals and sessions alike.
  it("round-trips checkKind (R5) and about (R7); an unknown value of either is dropped, the criterion kept", () => {
    const stored = {
      ...ok,
      key: "sources",
      statement: "Three sources compared",
      checkKind: "learning",
      about: "method",
    };
    const [c] = readCriteria(JSON.parse(JSON.stringify([stored])));
    expect(c).toEqual(stored);
    const [loose] = readCriteria([
      { ...ok, checkKind: "vibes", about: "answer" },
    ]);
    expect(loose).toEqual(ok);
  });

  // W1 (work model): the output a criterion checks survives every read; a
  // blank or non-string one reads as none named.
  it("round-trips outputKey; a blank or non-string one is dropped, the criterion kept", () => {
    const stored = { ...ok, outputKey: "pr-backend" };
    const [c] = readCriteria(JSON.parse(JSON.stringify([stored])));
    expect(c).toEqual(stored);
    for (const outputKey of ["", "  ", 3, null]) {
      expect(readCriteria([{ ...ok, outputKey }])).toEqual([ok]);
    }
  });

  it("a stage criterion keeps its outputKey through collectPlaybookCriteria", () => {
    const [c] = collectPlaybookCriteria({
      stages: [{ key: "pr", criteria: [{ ...ok, outputKey: "pr-backend" }] }],
    });
    expect(c).toEqual({ ...ok, outputKey: "pr-backend", stageKey: "pr" });
  });

  // P8 (pathways): a measure's arguments ride on `check.params`; a reader
  // that rebuilt the check without them would turn every measure into a
  // capability run with no question to answer.
  it("round-trips check.params; a non-object one is dropped, the criterion kept", () => {
    const measured = {
      key: "ten-meetings",
      statement: "Ten meetings are logged",
      check: {
        kind: "capability",
        capability: "measure.check",
        params: {
          op: "entities.list",
          params: { profileSlug: "meeting" },
          threshold: 10,
          comparator: "gte",
        },
      },
    };
    const [c] = readCriteria(JSON.parse(JSON.stringify([measured])));
    expect(c).toEqual(measured);
    const [s] = collectPlaybookCriteria({
      stages: [{ key: "meet", criteria: [measured] }],
    });
    expect(s).toEqual({ ...measured, stageKey: "meet" });
    for (const params of ["x", 3, null, ["op"]]) {
      const [loose] = readCriteria([
        { ...measured, check: { ...measured.check, params } },
      ]);
      expect(loose!.check).toEqual({
        kind: "capability",
        capability: "measure.check",
      });
    }
  });
});

describe("collectPlaybookCriteria", () => {
  it("playbook-level first, then each stage's with stageKey stamped", () => {
    const out = collectPlaybookCriteria({
      criteria: [ok],
      stages: [
        {
          key: "build",
          criteria: [
            { key: "lint", statement: "Lint clean", check: { kind: "judge" } },
          ],
        },
        { key: "ship", criteria: [{ ...ok, statement: "dup key dropped" }] },
        { key: "empty" },
      ],
    });
    expect(out.map((c) => [c.key, c.stageKey])).toEqual([
      ["tsc", undefined],
      ["lint", "build"],
    ]);
  });

  it("an empty playbook has no criteria", () => {
    expect(collectPlaybookCriteria({})).toEqual([]);
  });

  it("returns every criterion a playbook carries, past any cap (the merge decides)", () => {
    const stages = Array.from({ length: 10 }, (_, s) => ({
      key: `s${s}`,
      criteria: [0, 1, 2].map((i) => ({ ...ok, key: `s${s}c${i}` })),
    }));
    expect(collectPlaybookCriteria({ stages })).toHaveLength(30);
  });
});

describe("a criterion copied from the goal (fromGoal)", () => {
  const goalCopy = {
    ...ok,
    statement: "The goal's wording",
    required: false,
    fromGoal: true as const,
  };

  it("survives the reader, and never comes from a playbook", () => {
    expect(readCriteria([goalCopy])[0]!.fromGoal).toBe(true);
    expect(collectPlaybookCriteria({ criteria: [goalCopy] })).toEqual([
      { ...ok, statement: "The goal's wording", required: false },
    ]);
  });

  it("yields to the playbook's criterion under the same key, so its check is not loosened", () => {
    const own = readCriteria([goalCopy, { ...ok, key: "mine" }]);
    const playbook = readCriteria([ok]);
    expect(mergeCriteria(own, playbook)).toEqual([
      { ...ok, key: "mine" },
      playbook[0],
    ]);
    // CONTROL: the session's own wording still wins.
    const { fromGoal: _g, ...declared } = own[0]!;
    expect(mergeCriteria([declared], playbook)).toEqual([declared]);
  });
});

describe("criteriaOverflow", () => {
  const list = (n: number, prefix: string) =>
    Array.from({ length: n }, (_, i) => ({
      ...ok,
      key: `${prefix}${i}`,
      check: { kind: "judge" as const },
    }));

  it("a playbook's 12 and 12 of the session's own fit", () => {
    expect(
      criteriaOverflow(
        list(MAX_SESSION_CRITERIA, "own"),
        list(MAX_SESSION_CRITERIA, "pb")
      )
    ).toBeNull();
  });

  it("one past the stored cap is refused, in counts", () => {
    expect(
      criteriaOverflow(
        list(MAX_SESSION_CRITERIA + 1, "own"),
        list(MAX_SESSION_CRITERIA, "pb")
      )
    ).toMatch(
      /at most 24 criteria: its playbook brings 12 and it declares 13 of its own, 25 in all/
    );
  });

  it("a key the session shares with its playbook counts once", () => {
    expect(
      criteriaOverflow(
        list(MAX_SESSION_CRITERIA + 1, "k"),
        list(MAX_SESSION_CRITERIA, "k")
      )
    ).toBeNull();
  });
});

describe("resolveStageGate — check", () => {
  it("reads a check gate (and never gives it a proposal type)", () => {
    expect(
      resolveStageGate({
        gate: { kind: "check", proposalType: "playbook.stage_gate" },
      })
    ).toEqual({ kind: "check" });
  });
});
