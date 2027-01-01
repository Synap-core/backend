/**
 * The Renderers card, rendered (react-dom/server) in the states it answers:
 * loading, a failed read (error + Try again, never "Not installed"), not
 * installed (Install), an update (its mark, ONE Update, no Reinstall beside
 * it), an update that needs a newer pod (a door, no Update), a failed updates
 * read (Try again, no Pause/Resume), and a refusal as an ErrorNote with, when the
 * pod is not enrolled, the command that fixes it.
 */
import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn() }),
  usePathname: () => "/settings/renderers",
}));
vi.mock("../../../../../lib/trpc", () => ({ trpc: {} }));

import { RenderersBody, type RenderersBodyState } from "./renderers-card";
import type { RenderersCardView } from "../../../display/renderers/_lib/renderers-model";
import { en } from "../../../display/renderers/_lib/copy";

const render = (state: RenderersBodyState) =>
  renderToStaticMarkup(<RenderersBody state={state} />);

const noop = () => {};
const ready = (
  view: Partial<RenderersCardView>,
  pending: Extract<RenderersBodyState, { kind: "ready" }>["pending"] = null
): RenderersBodyState => ({
  kind: "ready",
  view: {
    mark: null,
    secondary: { key: "renderers.version", params: { date: "20 Nov" } },
    version: "h-1a2b3c",
    notes: [],
    door: null,
    primary: null,
    overflow: [],
    error: null,
    updates: "ok",
    proposalId: null,
    whatsNew: null,
    plansDoor: "licence",
    ...view,
  },
  owner: false,
  pending,
  onInstall: noop,
  onReinstall: noop,
  onUpdate: noop,
  onUndo: noop,
  onPause: noop,
  onRetryUpdates: noop,
});

describe("RenderersBody", () => {
  // Catches: release notes laid out at rest (they are one rung away).
  it("What's new is a closed disclosure at rest: its title, never the notes", () => {
    const out = render(
      ready({
        whatsNew: {
          title: { key: "renderers.whatsNew.available" },
          changes: [{ date: "2026-12-08", summary: "Tables are rebuilt." }],
        },
      })
    );
    expect(out).toContain("What’s new in this update");
    expect(out).toContain('aria-expanded="false"');
    expect(out).not.toContain("Tables are rebuilt.");
  });

  it("no notes: no disclosure", () => {
    const out = render(ready({}));
    expect(out).not.toContain("What’s new");
    expect(out).not.toContain("aria-expanded");
  });

  it("loading draws a row skeleton, no state yet", () => {
    const out = render({ kind: "loading" });
    expect(out).toContain('aria-busy="true"');
    expect(out).not.toContain(en["renderers.state.none"]);
  });

  // Catches: a failed status read shown as "Not installed" with Install.
  it("a failed read is an error with Try again, never Not installed", () => {
    const out = render({ kind: "failed", onRetry: noop });
    expect(out).toContain("Couldn’t read which renderers this pod has.");
    expect(out).toContain(">Try again<");
    expect(out).not.toContain(en["renderers.state.none"]);
    expect(out).not.toContain(">Install<");
  });

  it("not installed: the mark, the short line, and Install", () => {
    const out = render(
      ready({
        mark: { kind: "unknown", label: { key: "renderers.state.none" } },
        secondary: { key: "renderers.none" },
        primary: { kind: "install" },
      })
    );
    expect(out).toContain(en["renderers.state.none"]);
    expect(out).toContain(en["renderers.none"]);
    expect(out).toContain(">Install<");
  });

  it("an update: its mark and ONE Update; Reinstall is not on the card", () => {
    const out = render(
      ready({
        mark: { kind: "stale", label: { key: "renderers.state.available" } },
        secondary: {
          key: "renderers.update.available",
          params: { date: "23 Nov" },
        },
        version: "h-2",
        notes: [{ key: "renderers.update.soakShortly" }],
        primary: { kind: "update", version: "h-2" },
        overflow: ["pause"],
      })
    );
    expect(out).toContain(en["renderers.state.available"]);
    expect(out).toContain("An update published 23 Nov is available");
    expect(out).not.toContain("h-2");
    expect(out).toContain(en["renderers.update.soakShortly"]);
    expect(out.match(/>Update</g)).toHaveLength(1);
    expect(out).not.toContain(en["renderers.action.reinstall"]);
    expect(out).toContain(`aria-label="${en["renderers.action.more"]}"`);
  });

  it("the pressed act shows it is running", () => {
    const out = render(
      ready({ primary: { kind: "update", version: "h-2" } }, "update")
    );
    expect(out).toContain('data-loading="true"');
  });

  // Catches: an Update offered for a version this pod refuses.
  it("needs a newer pod: a door to 'How to update now', no Update", () => {
    const out = render(
      ready({
        mark: { kind: "stale", label: { key: "renderers.state.needsPod" } },
        notes: [{ key: "renderers.update.requires" }],
        primary: { kind: "update-pod" },
      })
    );
    expect(out).toContain(en["renderers.action.updatePod"]);
    expect(out).toContain('href="/updates#update-now"');
    expect(out).not.toContain(">Update<");
  });

  it("automatic updates off: a door to the Auto-update card", () => {
    const out = render(
      ready({
        notes: [{ key: "renderers.update.autoOff" }],
        door: "auto-update",
      })
    );
    expect(out).toContain('href="/updates#auto-update"');
  });

  // Catches: a failed updates read that keeps Pause/Resume and no retry.
  it("a failed updates read: an error with Try again", () => {
    const out = render(ready({ updates: "failed", overflow: ["reinstall"] }));
    expect(out).toContain(en["renderers.updates.failed"]);
    expect(out).toContain(">Try again<");
  });

  it("Undo names what it undoes for a screen reader, never by its hash", () => {
    const out = render(
      ready({ primary: { kind: "undo", receiptId: "r", version: "h-2" } })
    );
    expect(out).toContain('aria-label="Undo the update"');
    expect(out).not.toContain("h-2");
  });

  // Catches: the machine version (`h-<hash>`) as the line a person reads.
  it("installed: the line is the day it was installed; the hash is only on demand", () => {
    const out = render(ready({}));
    expect(out).toContain("Installed 20 Nov");
    expect(out).not.toContain("h-1a2b3c");
  });

  it("no plan: one filled button, See plans, on the landing site in a new tab", () => {
    vi.stubEnv("POD_PUBLIC_URL", "https://ada.pod.synap.live");
    const state = ready({
      notes: [{ key: "renderers.plan.gives" }],
      primary: { kind: "see-plans" },
      overflow: ["install"],
    });
    if (state.kind !== "ready") throw new Error("fixture");
    // An admin who is not the owner is told who can, with no button.
    const admin = render(state);
    expect(admin).toContain(en["renderers.plan.ownerAdds"]);
    expect(admin).not.toContain("/account/renderer");
    const out = render({ ...state, owner: true });
    expect(out).toContain(en["renderers.plan.gives"]);
    const door = out.match(/<a [^>]*>/)?.[0] ?? "";
    expect(door).toContain(
      'href="https://www.synap.live/account/renderer?pod=ada.pod.synap.live"'
    );
    expect(door).toContain('target="_blank"');
    expect(out.match(/\bbg-primary\b/g)).toHaveLength(1);
    vi.unstubAllEnvs();
  });

  it("Licence is the owner's, on the full renderer, never beside See plans", () => {
    const at = (
      owner: boolean,
      view: Partial<RenderersCardView> = {}
    ): string => {
      const state = ready(view);
      if (state.kind !== "ready") throw new Error("fixture");
      return render({ ...state, owner });
    };
    expect(at(true)).toContain("/account/renderer");
    expect(at(true)).toContain(`${en["renderers.licence"]}`);
    expect(at(false)).not.toContain("/account/renderer");
    expect(at(true, { plansDoor: null })).not.toContain("/account/renderer");
    const plans = at(true, { plansDoor: "see-plans" });
    expect(plans).toContain("/account/renderer");
    expect(plans).toContain(en["renderers.plan.see"]);
    expect(
      at(true, { primary: { kind: "see-plans" } }).match(/account\/renderer/g)
    ).toHaveLength(1);
  });

  // Catches: a refusal that only shows as a raw install error.
  it("a refusal stays on the card as an ErrorNote, in words", () => {
    const out = render(
      ready({
        error: {
          line: { key: "renderers.refused.plan_required" },
          detail: "The official renderers come with a Synap plan…",
          byPassAt: null,
          enroll: false,
        },
      })
    );
    expect(out).toContain('role="alert"');
    expect(out).toContain("needs a Synap plan");
    expect(out).toContain("Copy details");
    expect(out).not.toContain("synap pod-key enroll");
  });

  it("a failed update with the pod's own reason shows that reason, not the generic line", () => {
    const out = render(
      ready({
        error: {
          line: { key: "renderers.update.failedNow" },
          why: "Version h-1 of the renderer bundle is no longer at the control plane.",
          detail: "d",
          byPassAt: null,
          enroll: false,
        },
      })
    );
    expect(out).toContain("is no longer at the control plane");
    expect(out).not.toContain(en["renderers.update.failedNow"]);
  });

  it("a pod that is not enrolled is told the command", () => {
    const out = render(
      ready({
        error: {
          line: { key: "renderers.refused.pod_not_enrolled" },
          detail: "x",
          byPassAt: "2026-11-23T11:00:00.000Z",
          enroll: true,
        },
      })
    );
    expect(out).toContain(en["renderers.refused.pod_not_enrolled"]);
    expect(out).toContain("synap pod-key enroll");
    expect(out).toContain("This pod tried on its own");
  });

  it("a request in review: its door, and the line saying so", () => {
    const out = render(
      ready({
        primary: { kind: "open-request", proposalId: "p-1" },
        proposalId: "p-1",
      })
    );
    expect(out).toContain(en["renderers.proposed"]);
    expect(out).toContain(en["renderers.proposed.open"]);
    expect(out).not.toContain(">Install<");
  });
});
