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
import type { ReactionDeclaration, ReactionFact } from "./reactions.js";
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

  it("a durable fact (R4) names its subject, unless no door moves that kind of subject", () => {
    expect(
      targetsOfVia(
        { subjectType: "focus_session", subjectId: "s-1" },
        { link: "subject" }
      )
    ).toEqual([{ subjectType: "focus_session", subjectId: "s-1" }]);
    expect(
      targetsOfVia(
        { subjectType: "automation", subjectId: "a-1" },
        { link: "subject" }
      )
    ).toEqual([{ subjectType: "automation", subjectId: "a-1" }]);
    expect(
      targetsOfVia(
        { subjectType: "external_message", subjectId: "m-1" },
        { link: "subject" }
      )
    ).toEqual([]);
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

  it("plans a durable fact (R4) the same way, on the fact's subject", async () => {
    seen.length = 0;
    const fact: ReactionFact = {
      kind: "fact",
      transitionId: "ev-1",
      type: "entity.create.completed",
      subjectType: "entity",
      subjectId: "e-2",
      userId: "u",
      workspaceId: null,
      sessionId: null,
      agentUserId: null,
      occurredAt: "2026-12-15T00:00:00.000Z",
      data: {},
    };
    const writes = await asReaction.planFact!(fact, rule({ link: "subject" }));
    expect(writes.map((w) => w.target)).toEqual([
      { subjectType: "entity", subjectId: "e-2" },
    ]);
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
