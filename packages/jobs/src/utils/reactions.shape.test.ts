/**
 * The rule SHAPE the hand-wired reactors convert into, pure:
 *   - a move rule may hear ANY subject's move (`subjectType: "*"`), in the
 *     matcher, in the reactor's queue gate for a declared source, and nowhere
 *     wider (its other filters still apply);
 *   - a fact rule may filter the fact's top-level `data` (`where`);
 *   - `hearsUnchained: "moves"` lets a rule's MOVES follow a move another
 *     rule made, where `true` keeps its acts only;
 *   - the lint over the declared list: every built-in names its area and sits
 *     in that area's file, ids are unique, and every opt-out states its why.
 *
 * NEGATIVE CONTROL (`negctl/feat/w1-declared-rule-shape`): with the `"*"`
 * branch dropped from `reactionMatches` and the `"moves"` arm dropped from
 * `decideReactions`, the `"*"` and `"moves"` cases below go red.
 *
 * Not covered here: a declared source's rules (a relation's roll-ups name
 * `area: "things"` in api `relation-reactions.ts`, read with the database);
 * the lint reads the built-ins only.
 */
import { afterEach, describe, expect, it } from "vitest";
import {
  BUILT_IN_REACTIONS,
  MAX_REACTION_DEPTH,
  REACTION_AREAS,
  decideReactionWrites,
  factReactionMatches,
  isFactWhen,
  isPlannedMove,
  reactionMatches,
  registerReactionSource,
  resetReactionRegistryForTests,
  someDeclaredRuleHears,
  type BuiltInReaction,
  type PlannedWrite,
  type ReactionDeclaration,
} from "./reactions.js";
import { HEARS_EVERY_FACT } from "./reactions/built-ins/hears.js";
import { BUILT_INS_BY_AREA } from "./reactions/built-ins/index.js";

const rule = (
  id: string,
  over: Partial<ReactionDeclaration> = {}
): ReactionDeclaration => ({
  id,
  title: `Rule ${id}`,
  when: { subjectType: "*" },
  via: { link: "subject" },
  do: { effect: "close_ask" },
  order: 50,
  source: "declared",
  area: "proposals",
  enabled: true,
  ...over,
});

const move = (subjectId: string, to: string): PlannedWrite => ({
  target: { subjectType: "proposal", subjectId },
  to,
  toCategory: "lost",
  expectedFrom: "pending",
  ownerUserId: "u1",
  detail: {},
  say: { name: `Proposal ${subjectId}`, applied: "Retired it." },
});

afterEach(() => resetReactionRegistryForTests());

describe('a rule on any subject\'s move (`subjectType: "*"`)', () => {
  it("matches every subject's move, and its other filters still apply", () => {
    const any = rule("any");
    for (const subjectType of [
      "entity",
      "proposal",
      "focus_session",
      "playbook_run",
      "slot",
    ] as const) {
      expect(
        reactionMatches(any, { subjectType, to: "x", category: "active" })
      ).toBe(true);
    }
    const anyDone = rule("any-done", {
      when: { subjectType: "*", category: ["done"] },
    });
    expect(
      reactionMatches(anyDone, {
        subjectType: "track",
        to: "achieved",
        category: "done",
      })
    ).toBe(true);
    expect(
      reactionMatches(anyDone, {
        subjectType: "track",
        to: "active",
        category: "active",
      })
    ).toBe(false);
    // A rule on one subject still hears only that one.
    const one = rule("one", { when: { subjectType: "proposal" } });
    expect(
      reactionMatches(one, {
        subjectType: "entity",
        to: "x",
        category: "active",
      })
    ).toBe(false);
  });

  it("a declared source listening to any subject queues every move; nothing listens before it is registered", () => {
    expect(someDeclaredRuleHears("entity")).toBe(false);
    registerReactionSource({
      id: "one",
      subjectTypes: ["proposal"],
      list: async () => [],
    });
    expect(someDeclaredRuleHears("proposal")).toBe(true);
    expect(someDeclaredRuleHears("entity")).toBe(false);
    registerReactionSource({
      id: "any",
      subjectTypes: ["*"],
      list: async () => [],
    });
    expect(someDeclaredRuleHears("entity")).toBe(true);
  });
});

describe("a fact rule's `where` (equality on top-level data)", () => {
  const staged = rule("staged", {
    when: {
      on: "fact",
      type: ["focus_session.stage_changed.completed"],
      where: { toStage: ["post", "review"] },
    },
  });
  const type = "focus_session.stage_changed.completed";

  it("matches a fact whose key holds one of the listed strings", () => {
    expect(
      factReactionMatches(staged, { type, data: { toStage: "post" } })
    ).toBe(true);
    expect(
      factReactionMatches(staged, { type, data: { toStage: "review" } })
    ).toBe(true);
  });

  it("misses another value, a missing key, a non-string, or another type", () => {
    expect(
      factReactionMatches(staged, { type, data: { toStage: "pre" } })
    ).toBe(false);
    expect(factReactionMatches(staged, { type, data: {} })).toBe(false);
    expect(factReactionMatches(staged, { type })).toBe(false);
    expect(factReactionMatches(staged, { type, data: { toStage: 1 } })).toBe(
      false
    );
    expect(
      factReactionMatches(staged, {
        type: "focus_session.slot_answered.completed",
        data: { toStage: "post" },
      })
    ).toBe(false);
  });

  it("every key must match; no `where` matches on the type alone", () => {
    const both = rule("both", {
      when: {
        on: "fact",
        type: [type],
        where: { toStage: ["post"], fromStage: ["draft"] },
      },
    });
    expect(
      factReactionMatches(both, {
        type,
        data: { toStage: "post", fromStage: "draft" },
      })
    ).toBe(true);
    expect(
      factReactionMatches(both, {
        type,
        data: { toStage: "post", fromStage: "work" },
      })
    ).toBe(false);
    const plain = rule("plain", { when: { on: "fact", type: [type] } });
    expect(factReactionMatches(plain, { type })).toBe(true);
  });

  it("a rule that skips a sync misses its mirror writes, and hears every other", () => {
    const edits = rule("edits", {
      when: { on: "fact", type: [type], skipsSync: true },
    });
    expect(factReactionMatches(edits, { type, origin: "sync" })).toBe(false);
    expect(factReactionMatches(edits, { type, origin: "merge" })).toBe(true);
    expect(factReactionMatches(edits, { type })).toBe(true);
    const all = rule("all", { when: { on: "fact", type: [type] } });
    expect(factReactionMatches(all, { type, origin: "sync" })).toBe(true);
  });

  it("a family hears every outside fact under it, and with `podActs` only the ones their writer marked", () => {
    const outside = rule("outside", {
      when: { on: "fact", type: ["dev.*"] },
    });
    expect(factReactionMatches(outside, { type: "dev.commit" })).toBe(true);
    expect(factReactionMatches(outside, { type: "ci.finished" })).toBe(false);
    // A prefix alone is no family: only a catalogued outside one is.
    expect(factReactionMatches(outside, { type: "devious.commit" })).toBe(
      false
    );
    const entities = rule("entities", {
      when: { on: "fact", type: ["entity.*"] },
    });
    expect(
      factReactionMatches(entities, { type: "entity.update.completed" })
    ).toBe(false);
    const acted = rule("acted", {
      when: { on: "fact", type: ["dev.*"], podActs: true },
    });
    expect(factReactionMatches(acted, { type: "dev.commit" })).toBe(false);
    expect(
      factReactionMatches(acted, { type: "dev.pr_merged", podActs: true })
    ).toBe(true);
  });

  it("a type whose rule waits (`afterSeconds`) is heard by no other built-in", () => {
    const facts = BUILT_IN_REACTIONS.flatMap((r) =>
      isFactWhen(r.when) ? [{ id: r.id, when: r.when }] : []
    );
    const waiting = facts.filter((f) => f.when.afterSeconds);
    expect(waiting.map((f) => f.id)).toEqual([
      "builtin:reviewed-import-is-summed-up",
    ]);
    for (const w of waiting) {
      for (const type of w.when.type) {
        expect(
          facts.filter((f) => f.when.type.includes(type)).map((f) => f.id),
          `${type}: its one job waits, so every rule on it would wait too`
        ).toEqual([w.id]);
      }
    }
  });
});

describe('`hearsUnchained: "moves"`: a rule that retires what another rule\'s move made moot', () => {
  const made = rule("maker");
  const caused = {
    transitionId: "t-2",
    cause: {
      reactionId: "maker",
      transitionId: "t-1",
      chainId: "t-1",
      depth: 1,
    },
  };

  it("keeps its moves on a move a rule made without chains, one link deeper", () => {
    const retire = rule("retire", {
      hearsUnchained: "moves",
      hearsWhy: "test",
    });
    const out = decideReactionWrites({
      source: caused,
      planned: [{ reaction: retire, writes: [move("p1", "expired")] }],
      causedBy: made,
    });
    expect(out.skipped).toEqual([]);
    expect(
      out.decided.map((d) => [d.reaction.id, d.write.target.subjectId])
    ).toEqual([["retire", "p1"]]);
    expect(out.decided[0]!.cause).toMatchObject({
      reactionId: "retire",
      chainId: "t-1",
      depth: 2,
    });
  });

  it("without it, or with `true` (acts only), the same move stays not_chained", () => {
    for (const hears of [undefined, true] as const) {
      const out = decideReactionWrites({
        source: caused,
        planned: [
          {
            reaction: rule("retire", { hearsUnchained: hears }),
            writes: [move("p1", "expired")],
          },
        ],
        causedBy: made,
      });
      expect(out.decided).toEqual([]);
      expect(out.skipped.map((s) => s.code)).toEqual(["not_chained"]);
    }
  });

  it("the depth cap still stops it", () => {
    const out = decideReactionWrites({
      source: {
        transitionId: "t-9",
        cause: { ...caused.cause, depth: MAX_REACTION_DEPTH },
      },
      planned: [
        {
          reaction: rule("retire", {
            hearsUnchained: "moves",
            hearsWhy: "test",
          }),
          writes: [move("p1", "expired")],
        },
      ],
      causedBy: made,
    });
    expect(out.decided).toEqual([]);
    expect(out.skipped.map((s) => s.code)).toEqual(["chain_depth"]);
  });
});

describe("an act may target an access request or a document; a move may not", () => {
  it("competes on its own target, and is never a move", () => {
    const lift = (to: string): PlannedWrite => ({
      target: { subjectType: "access_request", subjectId: "ar1" },
      to,
      toCategory: "active",
      expectedFrom: null,
      ownerUserId: "u1",
      kind: "act",
      detail: {},
      say: { name: "Access", applied: "Lifted." },
    });
    expect(isPlannedMove(lift("lift"))).toBe(false);
    expect(isPlannedMove(move("p1", "expired"))).toBe(true);
    const out = decideReactionWrites({
      source: { transitionId: "t-1" },
      planned: [
        { reaction: rule("a"), writes: [lift("lift")] },
        { reaction: rule("b"), writes: [lift("lift")] },
      ],
      causedBy: null,
    });
    expect(out.decided.map((d) => d.reaction.id)).toEqual(["a"]);
    expect(out.skipped.map((s) => s.code)).toEqual(["same_write"]);
  });
});

describe("a fact from an unverified source only proposes, whatever the rule says", () => {
  const act: PlannedWrite = {
    kind: "act",
    target: { subjectType: "observation", subjectId: "o1" },
    to: "follow",
    toCategory: "active",
    expectedFrom: null,
    ownerUserId: "u1",
    detail: {},
    say: { name: "o1", applied: "Done." },
  };
  const closing: PlannedWrite = {
    ...act,
    kind: "move",
    target: { subjectType: "entity", subjectId: "e1" },
    to: "shipped",
    toCategory: "done",
  };
  // The most permissive rule there is: always on, exempt, terminal applied.
  const permissive = rule("permissive", {
    ...HEARS_EVERY_FACT,
    chains: true,
    terminal: "apply",
    terminalWhy: "test",
    alwaysOn: { why: "test" },
  });
  const modes = (unverified?: true) =>
    decideReactionWrites({
      source: { transitionId: "t-1", ...(unverified ? { unverified } : {}) },
      planned: [{ reaction: permissive, writes: [act, closing] }],
      causedBy: null,
    }).decided.map((d) => d.mode);

  it("an act and a move are both proposed; the same rule applies them on a trusted fact", () => {
    expect(modes(true)).toEqual(["propose", "propose"]);
    expect(modes()).toEqual(["apply", "apply"]);
  });
});

/** The lint: what every declared rule must say. Pure; empty = clean. */
function lintReaction(r: ReactionDeclaration): string[] {
  const out: string[] = [];
  const said = (s: string | undefined) => !!s && s.trim().length > 0;
  if (!r.area || !(REACTION_AREAS as readonly string[]).includes(r.area)) {
    out.push(`${r.id}: no area`);
  }
  if (r.terminal === "apply" && !said(r.terminalWhy)) {
    out.push(`${r.id}: terminal apply without terminalWhy`);
  }
  if (r.alwaysOn && !said(r.alwaysOn.why)) {
    out.push(`${r.id}: alwaysOn without a why`);
  }
  if (r.hearsUnchained === "moves" && !said(r.hearsWhy)) {
    out.push(`${r.id}: hears unchained moves without hearsWhy`);
  }
  if (r.hearsWhy !== undefined && r.hearsUnchained !== "moves") {
    out.push(`${r.id}: hearsWhy without hearsUnchained "moves"`);
  }
  return out;
}

describe("the lint over the declared list", () => {
  it("can still see each defect it hunts (a literal sample of each)", () => {
    const bad: Array<[Partial<ReactionDeclaration>, RegExp]> = [
      [{ area: undefined }, /no area/],
      [{ area: "nowhere" as never }, /no area/],
      [{ terminal: "apply" }, /terminalWhy/],
      [{ terminal: "apply", terminalWhy: "  " }, /terminalWhy/],
      [{ alwaysOn: { why: "" } }, /alwaysOn/],
      [{ hearsUnchained: "moves" }, /hearsWhy/],
      [{ hearsUnchained: true, hearsWhy: "x" }, /hearsWhy without/],
    ];
    for (const [over, says] of bad) {
      expect(lintReaction(rule("bad", over)).join("\n")).toMatch(says);
    }
    expect(lintReaction(rule("good"))).toEqual([]);
  });

  it("every built-in is clean, names its area, sits in that area's file, and has a unique id", () => {
    const byArea: Array<[string, readonly BuiltInReaction[]]> =
      Object.entries(BUILT_INS_BY_AREA);
    // Non-vacuity: the scan reads every area and every rule of the list.
    expect(byArea.map(([a]) => a).sort()).toEqual([...REACTION_AREAS].sort());
    const filed = byArea.flatMap(([, rules]) => rules);
    expect(filed.length).toBe(BUILT_IN_REACTIONS.length);
    expect(BUILT_IN_REACTIONS.length).toBeGreaterThanOrEqual(11);

    for (const [area, rules] of byArea) {
      for (const r of rules) expect([r.id, r.area]).toEqual([r.id, area]);
    }
    expect(BUILT_IN_REACTIONS.flatMap(lintReaction)).toEqual([]);
    const ids = BUILT_IN_REACTIONS.map((r) => r.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("the joined list keeps the fixed order (`order`, then `id`), whatever file a rule sits in", () => {
    const keys = BUILT_IN_REACTIONS.map((r) => [r.order, r.id] as const);
    const sorted = [...keys].sort(
      (a, b) => a[0] - b[0] || (a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0)
    );
    expect(keys).toEqual(sorted);
  });
});
