/**
 * The explicit-target effects (R3): a via names the targets, each is planned
 * on its own, and a rule whose via names none plans nothing. Pure: the
 * effects' doors are their own suites (api
 * `explicit-target-effects.pglite.test.ts`).
 */
import { describe, expect, it, vi } from "vitest";
import { databaseMock } from "@synap/database/testing";

vi.mock("@synap/database", (importOriginal) =>
  databaseMock(importOriginal, {})
);
vi.mock("@synap/events", () => ({}));

import {
  targetedReactionEffect,
  targetsOfVia,
  type TargetedEffect,
} from "./reaction-effects.js";
import type { ReactionDeclaration } from "./reactions.js";
import type { AnyTransitionPayload } from "@synap-core/types/lifecycle";

const move = {
  transitionId: "t-1",
  subjectType: "entity",
  subjectId: "e-1",
  to: "done",
  category: "done",
} as unknown as AnyTransitionPayload;

const rule = (via: ReactionDeclaration["via"]): ReactionDeclaration => ({
  id: "r",
  title: "R",
  when: { subjectType: "entity" },
  via,
  do: { effect: "notify", notification: "n.x" },
  order: 1,
  source: "declared",
  enabled: true,
});

describe("targetsOfVia", () => {
  it("`subject` names the thing that moved", () => {
    expect(targetsOfVia(move, { link: "subject" })).toEqual([
      { subjectType: "entity", subjectId: "e-1" },
    ]);
  });

  it("every other via is walked by its own effect: no explicit target", () => {
    for (const via of [
      { link: "outcome_ref" },
      { link: "run_session" },
      { link: "slot_stage" },
    ] as const) {
      expect(targetsOfVia(move, via)).toEqual([]);
    }
  });
});

describe("targetedReactionEffect", () => {
  const seen: unknown[] = [];
  const effect: TargetedEffect<"notify"> = {
    key: "notify",
    async planFor(target, params) {
      seen.push({ target, params });
      return {
        kind: "act",
        target,
        to: `notify:${params.notification}`,
        toCategory: "active",
        expectedFrom: null,
        ownerUserId: "u",
        detail: {},
        say: { name: "", applied: "" },
      };
    },
    async apply() {
      return { status: "unchanged" };
    },
  };
  const asReaction = targetedReactionEffect(effect);

  it("plans each target the via names, with the rule's own parameters", async () => {
    seen.length = 0;
    const writes = await asReaction.plan(move, rule({ link: "subject" }));
    expect(writes.map((w) => w.to)).toEqual(["notify:n.x"]);
    expect(seen).toEqual([
      {
        target: { subjectType: "entity", subjectId: "e-1" },
        params: { notification: "n.x" },
      },
    ]);
  });

  it("a via that names no target plans nothing, and never asks the effect", async () => {
    seen.length = 0;
    expect(await asReaction.plan(move, rule({ link: "outcome_ref" }))).toEqual(
      []
    );
    expect(seen).toEqual([]);
  });

  it("a rule whose effect is another plans nothing", async () => {
    seen.length = 0;
    expect(
      await asReaction.plan(move, {
        ...rule({ link: "subject" }),
        do: { effect: "resume" },
      })
    ).toEqual([]);
    expect(seen).toEqual([]);
  });
});
