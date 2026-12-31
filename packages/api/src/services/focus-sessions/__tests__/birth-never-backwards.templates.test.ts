/**
 * EVERY PLAYBOOK THE CATALOG SHIPS that sets its record's state, on a record at
 * every state of that record's own path: a run's start never moves it backwards.
 *
 * Derived from the real templates through the real converter, so a new playbook
 * joins by existing. A later step holds a finished record too. The writer that applies the rule: `stage-subject-status`.
 */
import { describe, it, expect } from "vitest";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { isTerminalLifecycleCategory } from "@synap-core/types/lifecycle";
import { resolveStageGate, type PlaybookStage } from "@synap/playbooks";
import { subjectMoveHold } from "../stage-subject-status.js";

const SRC = join(
  dirname(fileURLToPath(import.meta.url)),
  "../../../../../../../synap-app/packages/workspace-templates/src"
);
type Option = { key: string; category: "open" };
type Def = {
  profiles?: Array<{ slug: string; lifecycle?: { options?: Option[] } }>;
  playbooks?: Array<{
    name: string;
    subjectProfile?: { profileSlug?: string };
    stages?: PlaybookStage[];
  }>;
};
/** The Arch's leftovers are parked (founder, 2026-10-12). */
const PARKED = ["grants", "blockchain-ecosystem"];

const { toPackageDefinition } = await import(
  /* @vite-ignore */ join(SRC, "define.ts")
);
const { WORKSPACE_TEMPLATES } = await import(
  /* @vite-ignore */ join(SRC, "templates.ts")
);
const defs = Object.keys(WORKSPACE_TEMPLATES)
  .filter((slug) => !PARKED.includes(slug))
  .map((slug) => toPackageDefinition(slug) as Def);
const paths = new Map(
  defs
    .flatMap((d) => d.profiles ?? [])
    .filter((p) => p.lifecycle?.options?.length)
    .map((p) => [p.slug, p.lifecycle!.options!])
);
const setters = defs
  .flatMap((d) => d.playbooks ?? [])
  .filter((p) => p.stages?.some((s) => s.subjectStatus || s.onApproved));
/** Every state a playbook's steps write, entered or reached. */
const writes = setters.flatMap((p) =>
  p.stages!.flatMap((stage) =>
    [stage.subjectStatus, stage.onApproved].flatMap((value) =>
      value ? [{ p, stage, value }] : []
    )
  )
);
const pathOf = (p: (typeof setters)[number]) =>
  paths.get(p.subjectProfile?.profileSlug ?? "") ?? [];
const isFinished = (p: (typeof setters)[number], key: string) =>
  isTerminalLifecycleCategory(pathOf(p).find((o) => o.key === key)?.category);

/** Those whose start writes: an ungated first stage with a state. */
const starts = setters.flatMap((p) => {
  const first = p.stages![0]!;
  return first.subjectStatus && !resolveStageGate(first)
    ? [{ name: p.name, kind: p.subjectProfile?.profileSlug ?? "", first, p }]
    : [];
});

describe("a run's start never moves its record backwards, for every playbook shipped", () => {
  it("non-vacuity: the playbooks and their records' paths are read", () => {
    expect(setters.length).toBeGreaterThanOrEqual(25);
    expect(starts.length).toBeGreaterThanOrEqual(20);
    expect(starts.map((s) => s.name)).toContain("Bill a client");
    expect(starts.filter((s) => !paths.has(s.kind)).map((s) => s.name)).toEqual(
      []
    );
  });

  it.each(starts)("$name ($kind)", ({ kind, first, p }) => {
    const options = paths.get(kind)!;
    const value = first.subjectStatus!;
    const to = options.findIndex((o) => o.key === value);
    expect(to, `${kind} has the state ${value}`).toBeGreaterThanOrEqual(0);
    const hold = (current: string | null) =>
      subjectMoveHold({
        moment: "start",
        stages: p.stages!,
        stageKey: first.key,
        value,
        current,
        options,
      });
    // No state yet, or already there: nothing holds it.
    expect(hold(null)).toBeNull();
    expect(hold(value)).toBeNull();
    options.forEach((o, i) => {
      if (o.key === value) return;
      if (isTerminalLifecycleCategory(o.category))
        expect(hold(o.key), o.key).toBe("subject_finished");
      else if (i > to) expect(hold(o.key), o.key).toBe("subject_ahead");
      // Before it, unless a later step of this process carries that state.
      else if (
        !p.stages!.some((s) => [s.subjectStatus, s.onApproved].includes(o.key))
      )
        expect(hold(o.key), o.key).toBeNull();
    });
  });
});

describe("a later step never takes a finished record out without a person's word, for every playbook shipped", () => {
  it.each(setters.map((p) => ({ name: p.name, p })))("$name", ({ p }) => {
    for (const w of writes.filter((x) => x.p === p))
      for (const { key: current } of pathOf(p)) {
        if (current === w.value) continue;
        const hold = (personsWord: boolean) =>
          subjectMoveHold({
            moment: "step",
            stages: p.stages!,
            stageKey: w.stage.key,
            value: w.value,
            current,
            options: pathOf(p),
            personsWord,
          });
        const leaves = isFinished(p, current) && !isFinished(p, w.value);
        expect(hold(false), `${current} to ${w.value}`).toBe(
          leaves ? "subject_finished" : null
        );
        expect(hold(true), `${current} to ${w.value}`).toBeNull();
      }
  });

  // The rework the catalog means: work that finished the record, then a person
  // refuses it, and the step declares where it goes back to.
  it("whoever takes a finished record back does it on a PERSON's refusal", () => {
    const back = setters.flatMap((p) =>
      p.stages!.flatMap((stage, i) => {
        const to = p.stages!.find((s) => s.key === stage.onFail?.toStage);
        const before = p.stages![i - 1];
        const reached =
          (before?.expectedOutputs ?? []).length > 0
            ? before?.onApproved
            : undefined;
        return to?.subjectStatus &&
          reached &&
          isFinished(p, reached) &&
          !isFinished(p, to.subjectStatus)
          ? [{ name: p.name, gate: resolveStageGate(stage)?.kind }]
          : [];
      })
    );
    expect(back.map((b) => b.name)).toContain("Design to implementation");
    // A check that sends a finished record back would be nobody's word.
    expect(back.filter((b) => b.gate !== "human")).toEqual([]);
  });
});
