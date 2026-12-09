/**
 * Pod health's page model (pod health W3 lane C): each region's state, each
 * row ruling out a wrong outcome.
 *
 *  - header: the viewer's live run wins over everything (rules out "a second
 *    press starts a second run", brief R4); a pack waits → Review; no
 *    playbook → no button; a failed or unreadable read → failed, never a
 *    button drawn from half an answer;
 *  - the poll runs only while a run is live;
 *  - the run door's answers: started or live → open the run; blocked names
 *    the skills; proposed / draft link to it; a person's PRECONDITION_FAILED
 *    is the same "blocked";
 *  - sections: a failed or absent placement is never the cell (never "all
 *    good");
 *  - members get no page: `/health` is an admin route.
 */
import { describe, expect, it } from "vitest";
import { routeAccess, isMemberConsolePath } from "../../../../lib/route-policy";
import { wire } from "./health-fixture";
import {
  ANALYSIS_LIVE_POLL_MS,
  ANALYZE_SCOPES,
  HEALTH_SECTION_CELL,
  analysisPollMs,
  analyzeHeaderState,
  machineState,
  parseAnalysis,
  runFailure,
  runOutcome,
  sectionsRegion,
} from "./health-page-model";

const PB = "4c1cc17b-4a76-4c0b-a22b-3f4d99f47cf8";
const SESSION = "11111111-1111-4111-8111-111111111111";
const PROPOSAL = "22222222-2222-4222-8222-222222222222";

const answer = (over: Record<string, unknown> = {}) => ({
  playbook: { id: PB, name: "Analyze pod health" },
  live: null,
  pack: null,
  ...over,
});
const live = {
  sessionId: SESSION,
  runId: null,
  startedAt: "2026-12-09T10:00:00.000Z",
};
const pack = {
  proposalId: PROPOSAL,
  createdAt: "2026-12-09T09:00:00.000Z",
  itemCount: 4,
};
const read = (data: unknown) => ({ isLoading: false, isError: false, data });

describe("the header: Analyze with AI", () => {
  it("while reading: a placeholder, never a button", () => {
    expect(
      analyzeHeaderState({ isLoading: true, isError: false, data: undefined })
    ).toEqual({ kind: "reading" });
  });

  // Catches: a failed read drawn as the button (or as nothing).
  it("a failed read is failed, and so is an answer it cannot read", () => {
    expect(
      analyzeHeaderState({ isLoading: false, isError: true, data: undefined })
    ).toEqual({ kind: "failed" });
    for (const bad of [null, {}, { playbook: null }, answer({ live: {} })]) {
      expect(analyzeHeaderState(read(bad))).toEqual({ kind: "failed" });
    }
  });

  it("the playbook on this pod, nothing live, no pack: the button", () => {
    expect(analyzeHeaderState(read(answer()))).toEqual({
      kind: "ready",
      playbookId: PB,
    });
  });

  // Catches: a button that runs nothing on a pod without the playbook.
  it("no playbook on this pod: no button (OMIT)", () => {
    expect(analyzeHeaderState(read(answer({ playbook: null })))).toEqual({
      kind: "omit",
    });
  });

  // Catches (R4): the run door's already_running holds only a run with a
  // subject, so a header that ignores `live` starts a second run.
  it("the viewer's live run wins: Analyzing, with its run's page", () => {
    for (const data of [answer({ live }), answer({ live, pack })]) {
      expect(analyzeHeaderState(read(data))).toEqual({
        kind: "live",
        runHref: `/open/session/${SESSION}`,
      });
    }
  });

  it("a pending pack: Review the pack, Analyze again only with the playbook", () => {
    expect(analyzeHeaderState(read(answer({ pack })))).toEqual({
      kind: "pack",
      packHref: `/proposal/${PROPOSAL}`,
      playbookId: PB,
    });
    expect(analyzeHeaderState(read(answer({ pack, playbook: null })))).toEqual({
      kind: "pack",
      packHref: `/proposal/${PROPOSAL}`,
      playbookId: null,
    });
  });

  it("reads the door's answer, its ids only", () => {
    expect(parseAnalysis(answer({ live, pack }))).toEqual({
      playbookId: PB,
      live: { sessionId: SESSION },
      pack: { proposalId: PROPOSAL },
    });
  });

  it("offers the playbook's own scopes", () => {
    // The `scope` choice the "Analyze pod health" playbook declares.
    expect(ANALYZE_SCOPES.map((s) => s.value)).toEqual([
      "whole pod",
      "work",
      "reactions",
    ]);
  });
});

describe("the poll", () => {
  // Catches: a page that polls forever, or never sees its run end.
  it("refreshes every minute while a run is live, and only then", () => {
    expect(analysisPollMs(answer({ live }))).toBe(ANALYSIS_LIVE_POLL_MS);
    expect(analysisPollMs(answer())).toBe(false);
    expect(analysisPollMs(answer({ pack }))).toBe(false);
    expect(analysisPollMs(undefined)).toBe(false);
  });
});

describe("the run door's answers", () => {
  it("started, or already live: open the run", () => {
    for (const status of ["running", "already_running"]) {
      expect(runOutcome({ status, session: { id: SESSION } })).toEqual({
        kind: "opened",
        href: `/open/session/${SESSION}`,
      });
    }
  });

  it("blocked: names the skills it waits on", () => {
    expect(
      runOutcome({
        status: "blocked",
        message: "Nothing ran",
        unenabledSkills: [{ name: "Pod hygiene" }, { slug: "x" }],
      })
    ).toEqual({
      kind: "blocked",
      skills: ["Pod hygiene"],
      detail: "Nothing ran",
    });
  });

  it("proposed and draft: said, with a door to it", () => {
    expect(runOutcome({ status: "proposed", proposalId: PROPOSAL })).toEqual({
      kind: "proposed",
      href: `/proposal/${PROPOSAL}`,
    });
    expect(runOutcome({ status: "draft", session: { id: SESSION } })).toEqual({
      kind: "draft",
      href: `/open/session/${SESSION}`,
    });
  });

  // Catches: "the analysis is running" when nothing started.
  it("anything else did not start", () => {
    expect(runOutcome({ status: "skipped", message: "cooling" })).toEqual({
      kind: "notStarted",
      detail: "cooling",
    });
    expect(runOutcome({ status: "running", session: null })).toEqual({
      kind: "notStarted",
      detail: null,
    });
    expect(runOutcome("nope")).toEqual({ kind: "notStarted", detail: null });
  });

  it("a person's refusal for skills is the same blocked; any other throw failed", () => {
    expect(
      runFailure({
        message: "uses skills that are not enabled yet",
        data: { code: "PRECONDITION_FAILED" },
      })
    ).toEqual({
      kind: "blocked",
      skills: [],
      detail: "uses skills that are not enabled yet",
    });
    expect(
      runFailure({ message: "boom", data: { code: "INTERNAL_SERVER_ERROR" } })
    ).toEqual({ kind: "failed", detail: "boom" });
  });
});

describe("the sections: the bundle's health-section cell", () => {
  it("is the cell named health-section", () => {
    expect(HEALTH_SECTION_CELL).toBe("health-section");
  });

  it("the cell runs: placed by its key", () => {
    expect(
      sectionsRegion({
        state: "cell",
        cellKey: "cell:synap-renderers:health-section",
      })
    ).toEqual({ kind: "cell", cellKey: "cell:synap-renderers:health-section" });
  });

  // Catches: a failed renderer read drawn as the (calm) sections.
  it("failed is not ok: the failure, never the cell", () => {
    const failure = { step: "resolve" as const, code: "INTERNAL_SERVER_ERROR" };
    expect(sectionsRegion({ state: "failed", failure })).toEqual({
      kind: "failed",
      failure,
    });
  });

  // Catches: a pod with no plan shown as if everything were measured fine.
  it("absent is not ok: why, in the cell's place", () => {
    expect(sectionsRegion({ state: "absent", reason: "no-bundle" })).toEqual({
      kind: "absent",
      message: "sections.noBundle",
      rendererDoor: true,
    });
    expect(sectionsRegion({ state: "absent", reason: "no-cell" })).toEqual({
      kind: "absent",
      message: "sections.noCell",
      rendererDoor: false,
    });
  });

  it("loading waits", () => {
    expect(sectionsRegion({ state: "loading" })).toEqual({ kind: "loading" });
  });
});

describe("the machine", () => {
  const retry = () => {};
  it("loading, failed, unreadable, ready", () => {
    expect(
      machineState({ isLoading: true, isError: false, data: undefined }, retry)
        .kind
    ).toBe("loading");
    expect(
      machineState({ isLoading: false, isError: true, data: undefined }, retry)
        .kind
    ).toBe("failed");
    expect(machineState(read({ nope: 1 }), retry).kind).toBe("unreadable");
    expect(machineState(read(wire()), retry).kind).toBe("ready");
  });
});

describe("who sees the page", () => {
  // Catches: a member reaching a page whose every read is admin-only.
  it("owner and admins only: /health is an admin route", () => {
    expect(routeAccess("/health")).toBe("admin");
    expect(isMemberConsolePath("/health")).toBe(false);
  });
});
