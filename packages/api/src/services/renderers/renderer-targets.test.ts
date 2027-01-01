/**
 * The renderer TARGET vocabulary — what each door reads its target from, and
 * the one rule for which slot and scope a target has.
 */
import { describe, expect, it } from "vitest";

import {
  ATTACHED_LOOK_TARGET_KINDS,
  RENDERER_TARGETS,
  bindingSubjectKindFor,
  bindingSubjectKinds,
  isPerObjectBindingKind,
  perObjectTargetOfSubjectKind,
  readRendererTarget,
  rendererTargetProblem,
  type RendererTargetKind,
} from "./renderer-targets.js";
import { withCapabilityPage } from "../capabilities/bind-capability-renderer.js";

describe("readRendererTarget", () => {
  it("reads target {kind, id}, target {kind:'profile', slug}, and the older profileSlug", () => {
    expect(
      readRendererTarget({ target: { kind: "playbook", id: " p-1 " } })
    ).toEqual({
      kind: "playbook",
      id: "p-1",
    });
    expect(
      readRendererTarget({ target: { kind: "profile", slug: "deal" } })
    ).toEqual({
      kind: "profile",
      slug: "deal",
    });
    expect(readRendererTarget({ profileSlug: "deal" })).toEqual({
      kind: "profile",
      slug: "deal",
    });
  });

  it("answers with a sentence when the target cannot be read", () => {
    expect(readRendererTarget({})).toMatch(/target \{kind, id\}/);
    expect(
      readRendererTarget({
        profileSlug: "deal",
        target: { kind: "view", id: "v" },
      })
    ).toMatch(/not both/);
    expect(
      readRendererTarget({ target: { kind: "channel", id: "a" } })
    ).toMatch(
      /must be one of: profile, capability, playbook, view, automation, run, home/
    );
    expect(
      readRendererTarget({ target: { kind: "home", id: " w-1 " } })
    ).toEqual({ kind: "home", id: "w-1" });
    expect(readRendererTarget({ target: { kind: "view" } })).toMatch(
      /needs id/
    );
    expect(readRendererTarget({ target: { kind: "profile" } })).toMatch(
      /needs slug/
    );
  });
});

describe("rendererTargetProblem", () => {
  it("a profile keeps all four slots; a playbook and a view have detail only", () => {
    for (const slot of ["list", "detail", "card", "dashboard"]) {
      expect(rendererTargetProblem("profile", slot, "workspace")).toBeNull();
    }
    expect(rendererTargetProblem("playbook", "detail", "pod")).toBeNull();
    expect(rendererTargetProblem("view", "dashboard", "pod")).toMatch(
      /Its slots: detail/
    );
  });

  it("a capability has detail and dashboard, and no personal scope", () => {
    expect(
      rendererTargetProblem("capability", "dashboard", "workspace")
    ).toBeNull();
    expect(rendererTargetProblem("capability", "detail", "user")).toMatch(
      /Its scopes: workspace, pod/
    );
  });
});

describe("isPerObjectBindingKind", () => {
  it("is exactly the subject kinds per-object targets are named by (every one but a capability's page-set)", () => {
    const targets = Object.entries(RENDERER_TARGETS)
      .filter(
        ([, d]) =>
          d.subject === "object" &&
          d.store !== "capability_pages" &&
          d.store !== "attaches"
      )
      .map(([k]) => k)
      .sort();
    expect(targets).toEqual(["automation", "home", "playbook", "run", "view"]);
    const stored = targets
      .flatMap((k) => bindingSubjectKinds(k as RendererTargetKind))
      .sort();
    // A home is named by the kind its id opens as, never as `home`.
    expect(stored).toEqual([
      "automation",
      "playbook",
      "project",
      "run",
      "view",
      "workspace",
    ]);
    for (const k of stored) expect(isPerObjectBindingKind(k)).toBe(true);
    for (const k of [
      "home",
      "capability",
      // An entity kind's slug on real pods: the document target is named by
      // its target, never by this subject kind.
      "document",
      "profile",
      "task",
      "proposal",
      "constructor",
    ]) {
      expect(isPerObjectBindingKind(k)).toBe(false);
    }
  });

  it("names the target a stored subject kind belongs to, and the row's kind per opened object", () => {
    expect(perObjectTargetOfSubjectKind("workspace")).toBe("home");
    expect(perObjectTargetOfSubjectKind("project")).toBe("home");
    expect(perObjectTargetOfSubjectKind("run")).toBe("run");
    expect(perObjectTargetOfSubjectKind("deal")).toBeNull();
    expect(bindingSubjectKindFor("home", "project")).toBe("project");
    expect(bindingSubjectKindFor("run", "playbook_run")).toBe("run");
  });

  it("a Home is the surface in the scope's detail slot, shared: no personal Home", () => {
    expect(RENDERER_TARGETS.home.store).toBe("scope_home");
    expect(rendererTargetProblem("home", "detail", "workspace")).toBeNull();
    expect(rendererTargetProblem("home", "detail", "user")).toMatch(
      /Its scopes: workspace, pod, project/
    );
  });

  it("a document's look is the surface in its own detail slot, shared: no personal look", () => {
    expect(RENDERER_TARGETS.document.store).toBe("attaches");
    expect(perObjectTargetOfSubjectKind("document")).toBeNull();
    expect(ATTACHED_LOOK_TARGET_KINDS).toEqual([
      "document",
      "track",
      "session",
    ]);
    expect(rendererTargetProblem("document", "detail", "workspace")).toBeNull();
    expect(rendererTargetProblem("document", "card", "workspace")).toMatch(
      /Its slots: detail/
    );
    expect(rendererTargetProblem("document", "detail", "user")).toMatch(
      /Its scopes: workspace, pod/
    );
  });
});

describe("a goal's Home (`track`)", () => {
  it("is read by target, never by the subject kind: `track` stays an entity kind's slug (Music)", () => {
    expect(RENDERER_TARGETS.track.store).toBe("attaches");
    expect(perObjectTargetOfSubjectKind("track")).toBeNull();
    expect(isPerObjectBindingKind("track")).toBe(false);
    expect(rendererTargetProblem("track", "detail", "user")).toMatch(
      /Its scopes: workspace, pod/
    );
  });
});

describe("withCapabilityPage", () => {
  const ref = (cellKey: string) => ({
    kind: "cell" as const,
    cellKey,
    props: {},
  });
  it("replaces the page under its slot in place, keeping its title", () => {
    const pages = [
      { slot: "detail", title: "Mine", ref: ref("a") },
      { slot: "dashboard", title: "Dash", ref: ref("b") },
    ];
    expect(withCapabilityPage(pages, "detail", ref("c"))).toEqual([
      { slot: "detail", title: "Mine", ref: ref("c") },
      { slot: "dashboard", title: "Dash", ref: ref("b") },
    ]);
  });
  it("appends a new page titled from its slot, and removes one with null", () => {
    expect(withCapabilityPage([], "dashboard", ref("a"))).toEqual([
      { slot: "dashboard", title: "Dashboard", ref: ref("a") },
    ]);
    expect(
      withCapabilityPage(
        [{ slot: "detail", title: "D", ref: ref("a") }],
        "detail",
        null
      )
    ).toEqual([]);
  });
});
