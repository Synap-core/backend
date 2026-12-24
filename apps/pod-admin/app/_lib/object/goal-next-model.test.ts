import { describe, expect, it } from "vitest";
import {
  criterionMove,
  leadPlaybook,
  passedOver,
  nextCriterion,
  playbookMove,
  type CriterionPlaybookLike,
} from "./goal-next-model";

type Row = Parameters<typeof nextCriterion>[0][number];
const row = (key: string, state: string, over: Partial<Row> = {}): Row => ({
  key,
  mark: { state, label: state, tone: "neutral" } as unknown as Row["mark"],
  judgeable: false,
  servedBy: [],
  ...over,
});
const session = { sessionId: "s1", title: "Write it", status: "active" };

describe("criterionMove: one next move per criterion", () => {
  it("a session on it is the door, never a second Start", () => {
    for (const mark of ["under_way", "not_met", "not_started"]) {
      expect(criterionMove(row("a", mark, { servedBy: [session] }))).toEqual({
        kind: "working",
        session,
      });
    }
  });

  it("under way in a session the reader cannot open is still worked on", () => {
    expect(criterionMove(row("a", "under_way"))).toEqual({
      kind: "working",
      session: null,
    });
  });

  it("a claim is Accept for the judge, and waits on them for anyone else", () => {
    // A session still open on it changes nothing: the claim is the next move.
    const claim = { servedBy: [session] };
    expect(
      criterionMove(row("a", "claimed", { ...claim, judgeable: true })).kind
    ).toBe("accept");
    expect(criterionMove(row("a", "claimed", claim)).kind).toBe("judge");
  });

  it("met or not read offers nothing; open with nobody on it offers Start", () => {
    expect(criterionMove(row("a", "met")).kind).toBe("none");
    expect(criterionMove(row("a", "unknown", { servedBy: null })).kind).toBe(
      "none"
    );
    expect(criterionMove(row("a", "not_met")).kind).toBe("start");
  });
});

describe("nextCriterion: the one the page leads with", () => {
  it("the first open one nobody works on, in the goal's order", () => {
    expect(
      nextCriterion([
        row("met", "met"),
        row("worked", "under_way", { servedBy: [session] }),
        row("first", "not_started"),
        row("second", "not_started"),
      ])
    ).toEqual({ key: "first", act: "start" });
  });

  it("a claim that waits on this person comes before any Start", () => {
    expect(
      nextCriterion([
        row("open", "not_started"),
        row("claimed", "claimed", { judgeable: true }),
      ])
    ).toEqual({ key: "claimed", act: "accept" });
    // Not theirs to accept: they go on with the open one.
    expect(
      nextCriterion([row("claimed", "claimed"), row("open", "not_started")])
    ).toEqual({ key: "open", act: "start" });
  });

  it("none when everything is met or worked on", () => {
    expect(nextCriterion([row("a", "met"), row("b", "under_way")])).toBeNull();
  });
});

const playbook = (
  id: string,
  over: Partial<CriterionPlaybookLike> = {}
): CriterionPlaybookLike => ({
  id,
  name: id,
  why: "suggested",
  params: [],
  workspaceId: "w",
  subjectId: null,
  blocked: null,
  runs: { ended: 0, checked: 0 },
  ...over,
});

describe("leadPlaybook: the pod's order, the first that can start here", () => {
  it("keeps the pod's order", () => {
    expect(leadPlaybook([playbook("a"), playbook("b")])!.id).toBe("a");
    expect(leadPlaybook([])).toBeNull();
  });

  it("passes over the ones that cannot start here, and leads with none when none can", () => {
    const stuck = [
      playbook("record", { blocked: "record" }),
      playbook("nowhere", { blocked: "no_space" }),
      playbook("locked", { blocked: "no_access" }),
    ];
    expect(leadPlaybook([...stuck, playbook("ok")])!.id).toBe("ok");
    expect(leadPlaybook(stuck)).toBeNull();
  });

  it("asks for what it requires; what this page cannot ask for is a reason, not a start", () => {
    const asks = (type: string) =>
      playbookMove(
        playbook("p", { params: [{ name: "headline", type, required: true }] })
      );
    expect(asks("string")).toMatchObject({
      act: "ask",
      inputs: [{ name: "headline" }],
    });
    expect(asks("entity")).toEqual({ act: "blocked", why: "input" });
  });

  it("one that needs a record asks for it first, then for its own inputs, and can lead", () => {
    const needs = playbook("p", {
      blocked: "record",
      record: { kind: "lead", scope: "pod", role: true },
      params: [{ name: "headline", type: "string", required: true }],
    });
    expect(playbookMove(needs)).toMatchObject({
      act: "ask",
      inputs: [
        {
          field: "record",
          record: { kind: "lead", scope: "pod", workspaceId: "w" },
        },
        { name: "headline" },
      ],
    });
    expect(leadPlaybook([needs, playbook("ok")])!.id).toBe("p");
    // Something else it needs cannot be asked for: still a reason, not a start.
    expect(
      playbookMove({
        ...needs,
        params: [{ name: "house", type: "entity", required: true }],
      })
    ).toEqual({ act: "blocked", why: "input" });
  });

  it("names the one passed over for what its form cannot give, only when it comes before the lead", () => {
    const house = playbook("house", {
      params: [{ name: "house", type: "entity", required: true }],
    });
    const key = playbook("key", {
      params: [{ name: "api_key", type: "string", required: true }],
    });
    expect(passedOver([house, playbook("ok")])).toMatchObject({
      playbook: { id: "house" },
      label: "House",
      what: "record",
    });
    expect(passedOver([key])).toMatchObject({ what: "secret" });
    expect(passedOver([playbook("ok"), house])).toBeNull();
    // Blocked for another reason: that reason is already said beside it.
    expect(passedOver([playbook("x", { blocked: "no_access" })])).toBeNull();
  });
});
