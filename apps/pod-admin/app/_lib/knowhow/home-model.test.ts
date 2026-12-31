/**
 * Know-how's home summary, over items shaped as `knowhow.overview` returns
 * them: the lanes' counts and cuts, and what "Needs a look" counts and opens.
 */
import { describe, expect, it } from "vitest";
import { knowhowHomeOf, LANE_ROWS } from "./home-model";
import {
  leftOutSkillsOf,
  skillListRowsOf,
  type OverviewItemLike,
} from "./knowhow-model";
import { needsLookOf, ruleListRowsOf } from "./rules-model";

const item = (
  id: string,
  over: Partial<OverviewItemLike> = {}
): OverviewItemLike => ({
  id,
  kind: "skill",
  name: id,
  slug: null,
  when: null,
  appliesIn: { kind: "everywhere" },
  delivery: "when-it-fits",
  everyTurnBecause: [],
  ...over,
});
const rule = (id: string, over: Partial<OverviewItemLike> = {}) =>
  item(id, { kind: "rule", delivery: "every-turn", ...over });

const name = (where: string) => where;
const home = (items: OverviewItemLike[]) =>
  knowhowHomeOf(
    {
      items,
      lenses: [
        { workspaceId: null, roomUsed: 0.4 },
        { workspaceId: "w1", roomUsed: 0.9 },
      ],
    },
    name
  );

describe("the Skills lane", () => {
  it("counts each delivery group and cuts its rows; off is a count only", () => {
    const h = home([
      ...[1, 2, 3, 4].map((n) => item(`e${n}`, { delivery: "every-turn" })),
      ...[1, 2, 3].map((n) => item(`f${n}`)),
      item("o1", { delivery: "off" }),
      item("o2", { delivery: "draft" }),
      rule("r1"),
    ]);
    expect(h.skills.total).toBe(9);
    expect(h.skills.everyTurn.count).toBe(4);
    expect(h.skills.everyTurn.shown).toHaveLength(LANE_ROWS.everyTurn);
    expect(h.skills.whenItFits.count).toBe(3);
    expect(h.skills.whenItFits.shown).toHaveLength(LANE_ROWS.whenItFits);
    expect(h.skills.off).toBe(2);
  });

  it("leads a group with the skill the turns leave out", () => {
    const h = home([
      item("a"),
      item("b"),
      item("left-out", { skipped: "too-long" }),
    ]);
    expect(h.skills.whenItFits.shown[0]?.id).toBe("left-out");
  });
});

describe("the Rules lane", () => {
  it("is one line per where, in the Rules page's order, with its room", () => {
    const h = home([
      rule("mine", { appliesIn: { kind: "person", userId: "u" } }),
      rule("spaced", { appliesIn: { kind: "space", workspaceId: "w1" } }),
      rule("a"),
      rule("b"),
    ]);
    expect(h.rules.total).toBe(4);
    expect(h.rules.groups).toEqual([
      { where: "pod", count: 2, room: 0.4 },
      { where: "w1", count: 1, room: 0.9 },
      { where: "user", count: 1, room: undefined },
    ]);
  });
});

describe("Needs a look", () => {
  it("is absent when healthy (an off rule was left so on purpose)", () => {
    expect(
      home([item("a"), rule("r"), rule("off", { delivery: "off" })]).needsLook
    ).toBeNull();
  });

  it("counts the rules that need the person and the skills left out", () => {
    const h = home([
      rule("ended", { expiresAt: "2020-01-01T00:00:00.000Z" }),
      item("long", { skipped: "too-long" }),
    ]);
    expect(h.needsLook).toEqual({ count: 2 });
  });

  it("counts exactly what the Rules page's strip lists", () => {
    const items = [
      rule("ended", { expiresAt: "2020-01-01T00:00:00.000Z" }),
      rule("failing", { automationFailing: true }),
      item("long", { skipped: "too-long" }),
      item("full", { skipped: "no-room" }),
      item("fine"),
    ];
    const listed =
      needsLookOf(ruleListRowsOf(items)).length +
      leftOutSkillsOf(skillListRowsOf(items)).length;
    expect(listed).toBe(4);
    expect(home(items).needsLook?.count).toBe(listed);
  });

  it("counts a left-out skill on its own", () => {
    expect(home([item("s", { skipped: "no-room" })]).needsLook).toEqual({
      count: 1,
    });
  });
});
