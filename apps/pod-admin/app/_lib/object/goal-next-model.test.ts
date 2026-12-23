import { describe, expect, it } from "vitest";
import {
  criterionMove,
  leadPlaybook,
  nextCriterion,
  playbookAct,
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
  startsHere: true,
  mayStart: true,
  runs: { ended: 0, checked: 0 },
  ...over,
});

describe("leadPlaybook: the pod's order, the first that can start here", () => {
  it("keeps the pod's order", () => {
    expect(leadPlaybook([playbook("a"), playbook("b")])!.id).toBe("a");
    expect(leadPlaybook([])).toBeNull();
  });

  it("passes over one that needs a record, or that this person may not start", () => {
    const record = playbook("record", { startsHere: false });
    const locked = playbook("locked", { mayStart: false });
    expect(leadPlaybook([record, locked, playbook("ok")])!.id).toBe("ok");
    expect(leadPlaybook([record, locked])!.id).toBe("record");
  });

  it("asks for what it requires before it starts", () => {
    expect(
      playbookAct(
        playbook("p", {
          params: [{ name: "headline", type: "string", required: true }],
        })
      )
    ).toMatchObject({ act: "ask", inputs: [{ name: "headline" }] });
  });
});
