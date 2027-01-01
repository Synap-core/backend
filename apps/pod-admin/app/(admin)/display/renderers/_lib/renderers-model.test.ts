/**
 * Building blocks › Renderers, through its ONE pure view
 * (`renderersCardView`), driven from the pod's wire shapes:
 *   - each state has one mark, one primary and a ⋯ menu (no Reinstall beside
 *     an Update, no Update for a version that needs a newer pod, no Install
 *     while a request is in review);
 *   - has-an-update is the one rule (`packageHasUpdate`);
 *   - why a version waits is the pod's recorded reason, never guessed from a
 *     missing date;
 *   - a failed updates read is a retry and offers no Pause/Resume; a 403 omits
 *     the part;
 *   - a refusal is worded by the one reason map, whoever met it; every reason
 *     the pod's renderer fetch and install throw is worded (read from the
 *     pod's SOURCE, so a new reason joins this test by existing).
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import { catalogProblems } from "@synap-core/types/i18n";
import type { PackageUpdateReceipt } from "@synap-core/types/package-updates";

vi.mock("../../../../../lib/trpc", () => ({ trpc: {} }));

import { readRenderersStatus } from "../../../../_lib/object/content/use-object-renderer";
import { en, fr } from "./copy";
import { typedRefusalWhyOf } from "../../../marketplace/updates/_lib/updates-model";
import {
  SYNAP_RENDERERS_SLUG,
  WORDED_REASONS,
  readRenderersUpdates,
  renderersActFailureOf,
  renderersAttention,
  renderersCardView,
  renderersRefusalOf,
  type RenderersCardInput,
  type RenderersLast,
  type RenderersUpdatesRead,
} from "./renderers-model";

const NOW = Date.parse("2026-11-23T12:00:00.000Z");
const V1 = "h-111111111111";
const V2 = "h-222222222222";

/** `renderers.status` as the pod sends it. */
const status = (bundle: Record<string, unknown> | null) => {
  const s = readRenderersStatus({ bundle, defaults: {}, installed: [] });
  if (!s) throw new Error("fixture: not a status");
  return s;
};
const ours = (version: string) =>
  status({
    slug: SYNAP_RENDERERS_SLUG,
    version,
    setSha256: "a".repeat(64),
    reactVersion: "19.1.0",
  });

/** `renderers.updates` as the pod sends it. */
const updates = (over: Record<string, unknown> = {}): RenderersUpdatesRead => ({
  read: "ok",
  state: readRenderersUpdates({
    slug: SYNAP_RENDERERS_SLUG,
    latestVersion: V2,
    latestPublishedAt: "2026-11-23T10:00:00.000Z",
    checkedAt: "2026-11-23T11:50:00.000Z",
    installedRetired: false,
    refusal: null,
    hold: null,
    pausedAt: null,
    waitReason: null,
    applyAfter: null,
    ...over,
  }),
});

const receipt = (over: Record<string, unknown> = {}): PackageUpdateReceipt =>
  ({
    id: "r-1",
    slug: SYNAP_RENDERERS_SLUG,
    kind: "renderer-bundle",
    name: "Synap renderers",
    fromVersion: V1,
    toVersion: V2,
    appliedAt: "2026-11-23T11:00:00.000Z",
    source: "automatic",
    appliedBy: null,
    changes: [],
    undoUntil: "2026-12-23T11:00:00.000Z",
    undoneAt: null,
    ...over,
  }) as PackageUpdateReceipt;

const view = (over: Partial<RenderersCardInput>) =>
  renderersCardView({
    status: status(null),
    coverage: "yes",
    updates: { read: "ok", state: null },
    receipt: null,
    last: null,
    now: NOW,
    when: {
      until: (iso) => `until ${iso}`,
      since: (iso) => `since ${iso}`,
      date: (iso) => `date ${iso}`,
    },
    ...over,
  });

describe("renderersCardView: the states", () => {
  it("none: Not installed, short line, Install, no menu", () => {
    expect(view({})).toMatchObject({
      mark: { kind: "unknown", label: { key: "renderers.state.none" } },
      secondary: { key: "renderers.none" },
      primary: { kind: "install" },
      overflow: [],
      updates: "omit",
    });
  });

  // Catches: a second proposal filed from a card that already sent one.
  it("none, after a request was sent: its door, never a second Install", () => {
    const v = view({ last: { kind: "proposed", proposalId: "p-1" } });
    expect(v.primary).toEqual({ kind: "open-request", proposalId: "p-1" });
    expect(v.proposalId).toBe("p-1");
  });

  // Catches: the card saying Synap's can't be added beside another pack
  // (false since several packs per pod, #1843) and offering no Install.
  it("another pack, Synap's missing: named shortly, Install beside it", () => {
    const acme = status({
      slug: "acme-renderers",
      version: "1.2.0",
      setSha256: "b".repeat(64),
      reactVersion: "19",
    });
    const v = view({ status: acme });
    expect(v.secondary).toEqual({
      key: "renderers.other",
      params: { slug: "acme-renderers", version: "1.2.0" },
    });
    expect(v.notes).toEqual([{ key: "renderers.other.why" }]);
    expect(en["renderers.other.why"]).not.toMatch(/one set|can.t be added/);
    expect(v.primary).toEqual({ kind: "install" });
    expect(v.overflow).toEqual([]);
    // A request already filed: its door, never a second Install.
    const asked = view({
      status: acme,
      last: { kind: "proposed", proposalId: "p-2" },
    });
    expect(asked.primary).toEqual({ kind: "open-request", proposalId: "p-2" });
    expect(asked.proposalId).toBe("p-2");
  });

  it("current: no mark (healthy), no primary, Reinstall and Pause in ⋯", () => {
    const v = view({ status: ours(V2), updates: updates() });
    expect(v.mark).toBeNull();
    expect(v.primary).toBeNull();
    expect(v.overflow).toEqual(["reinstall", "pause"]);
  });

  // Catches: the line a person reads being the machine version (`h-<hash>`).
  it("current: the version reads as the day it was installed; the hash is the on-demand detail", () => {
    const packed = readRenderersStatus({
      bundle: null,
      defaults: {},
      installed: [],
      packs: [
        {
          slug: SYNAP_RENDERERS_SLUG,
          version: V2,
          versionInstalledAt: "2026-11-20T09:00:00.000Z",
          setSha256: "a".repeat(64),
          source: "synap",
          defaults: {},
          cells: [],
        },
      ],
      choices: { default: null, types: {} },
    })!;
    const v = view({ status: packed, updates: updates() });
    expect(v.secondary).toEqual({
      key: "renderers.version",
      params: { date: "date 2026-11-20T09:00:00.000Z" },
    });
    expect(v.version).toBe(V2);
    // A pod that did not say when: "Installed", never a made-up day.
    expect(view({ status: ours(V2), updates: updates() }).secondary).toEqual({
      key: "renderers.version.undated",
    });
    expect(
      view({ status: packed, last: { kind: "installed" } }).secondary
    ).toEqual({ key: "renderers.version.justInstalled" });
    // No line of the card prints the hash itself.
    for (const key of Object.keys(en) as Array<keyof typeof en>) {
      if (key.startsWith("renderers.") && key !== "renderers.version.detail") {
        if (key === "renderers.other") continue; // another set, named by its own slug
        expect(en[key]).not.toContain("{version}");
      }
    }
  });

  // Catches: Reinstall beside Update (it skips the receipt, the soak and Undo).
  it("update available: a mark, Update, Pause in ⋯ and no Reinstall", () => {
    const v = view({
      status: ours(V1),
      updates: updates({
        waitReason: "soak",
        applyAfter: "2026-11-24T10:00:00.000Z",
      }),
    });
    expect(v.mark).toEqual({
      kind: "stale",
      label: { key: "renderers.state.available" },
    });
    // When the update was published, never its hash (that is on demand).
    expect(v.secondary).toEqual({
      key: "renderers.update.available",
      params: { date: "date 2026-11-23T10:00:00.000Z" },
    });
    expect(v.version).toBe(V2);
    expect(
      view({ status: ours(V1), updates: updates({ latestPublishedAt: null }) })
        .secondary
    ).toEqual({ key: "renderers.update.available.undated" });
    expect(v.notes).toEqual([
      {
        key: "renderers.update.soak",
        params: { when: "until 2026-11-24T10:00:00.000Z" },
      },
    ]);
    expect(v.primary).toEqual({ kind: "update", version: V2 });
    expect(v.overflow).toEqual(["pause"]);
  });

  it("a soak already over says 'shortly', never 'now'", () => {
    const v = view({
      status: ours(V1),
      updates: updates({
        waitReason: "soak",
        applyAfter: "2026-11-23T11:00:00.000Z",
      }),
    });
    expect(v.notes).toEqual([{ key: "renderers.update.soakShortly" }]);
  });

  // Catches: an Update button for a version the pod refuses.
  it("needs a newer pod: its mark, and a door to update the pod instead of Update", () => {
    const v = view({
      status: ours(V1),
      updates: updates({
        waitReason: "held",
        hold: { version: V2, reason: "requires", detail: "x", at: "t" },
      }),
    });
    expect(v.mark?.label.key).toBe("renderers.state.needsPod");
    expect(v.primary).toEqual({ kind: "update-pod" });
    expect(v.notes).toEqual([{ key: "renderers.update.requires" }]);
  });

  // Catches: "automatic updates are off" said when they are on.
  it("why it waits is the pod's recorded reason", () => {
    const why = (over: Record<string, unknown>) =>
      view({ status: ours(V1), updates: updates(over) });
    expect(why({ waitReason: "auto_off" })).toMatchObject({
      notes: [{ key: "renderers.update.autoOff" }],
      door: "auto-update",
    });
    expect(why({ waitReason: "setting_unreadable" }).notes).toEqual([
      { key: "renderers.update.settingUnreadable" },
    ]);
    expect(why({ waitReason: "no_owner" }).notes).toEqual([
      { key: "renderers.update.noOwner" },
    ]);
    // Frozen catalog: nothing to press.
    expect(why({ waitReason: "frozen" }).primary).toBeNull();
    for (const reason of ["kit", "undone", "failed"]) {
      const v = why({
        waitReason: "held",
        hold: { version: V2, reason, detail: "", at: "t" },
      });
      expect(v.notes[0]?.key).toBe(
        {
          kit: "renderers.update.kit",
          undone: "renderers.update.undone",
          failed: "renderers.update.failed",
        }[reason]
      );
      expect(v.primary).toEqual({ kind: "update", version: V2 });
    }
    // A hold on another version does not hold this one; no reason, no note.
    expect(
      why({ hold: { version: "h-0", reason: "kit", detail: "", at: "t" } })
        .notes
    ).toEqual([]);
  });

  it("paused: its mark; Update still applies by hand; Resume in ⋯", () => {
    const v = view({
      status: ours(V1),
      updates: updates({ pausedAt: "t", waitReason: "paused" }),
    });
    expect(v.mark).toEqual({
      kind: "unknown",
      label: { key: "renderers.state.paused" },
    });
    expect(v.primary).toEqual({ kind: "update", version: V2 });
    expect(v.overflow).toEqual(["resume"]);
    // Nothing waiting: Resume is the primary.
    const idle = view({
      status: ours(V2),
      updates: updates({ pausedAt: "t" }),
    });
    expect(idle.primary).toEqual({ kind: "resume" });
    expect(idle.overflow).toEqual(["reinstall"]);
  });

  it("updated, Undo open: Undo is the primary, with a line saying when", () => {
    const v = view({
      status: ours(V2),
      updates: updates(),
      receipt: receipt(),
    });
    expect(v.primary).toEqual({ kind: "undo", receiptId: "r-1", version: V2 });
    expect(v.notes).toEqual([
      {
        key: "renderers.updated.auto",
        params: { when: "since 2026-11-23T11:00:00.000Z" },
      },
    ]);
    const closed = (over: Record<string, unknown>, installed = V2) =>
      view({
        status: ours(installed),
        updates: updates({ latestVersion: installed }),
        receipt: receipt(over),
      }).primary;
    expect(closed({ undoneAt: "t" })).toBeNull();
    expect(closed({ undoUntil: "2026-11-01T00:00:00.000Z" })).toBeNull();
    expect(closed({}, V1)).toBeNull(); // the pod moved on
  });

  // Catches: Pause/Resume drawn over a state the card never read.
  it("a failed updates read: a retry, no Pause/Resume, no Undo; a 403 omits the part", () => {
    const failed = view({
      status: ours(V1),
      updates: { read: "failed" },
      receipt: receipt({ toVersion: V1 }),
    });
    expect(failed.updates).toBe("failed");
    expect(failed.overflow).toEqual(["reinstall"]);
    expect(failed.primary).toBeNull();
    const forbidden = view({
      status: ours(V1),
      updates: { read: "forbidden" },
    });
    expect(forbidden.updates).toBe("omit");
    expect(forbidden.overflow).toEqual(["reinstall"]);
  });

  it("has-an-update is the one rule: two versions that are equal are not an update", () => {
    const v = view({
      status: ours(V2),
      updates: updates({ latestVersion: V2 }),
    });
    expect(v.mark).toBeNull();
  });
});

describe("renderersCardView: What's new (release notes)", () => {
  const OLD = {
    date: "2026-11-20",
    summary: "Boards drag cards between columns.",
  };
  const NEW = { date: "2026-12-08", summary: "Tables are rebuilt." };

  // Catches: the wire's notes never reaching the card (the seam is the reader).
  it("an available update shows what it brings: the newest notes the installed version lacks", () => {
    expect(
      view({
        status: ours(V1),
        updates: updates({
          waitReason: "soak",
          applyAfter: "2026-11-24T10:00:00.000Z",
          installedChanges: [OLD],
          latestChanges: [NEW, OLD],
        }),
      }).whatsNew
    ).toEqual({
      title: { key: "renderers.whatsNew.available" },
      changes: [NEW],
    });
  });

  it("current: the installed version's own notes", () => {
    expect(
      view({
        status: ours(V2),
        updates: updates({
          installedChanges: [NEW, OLD],
          latestChanges: [NEW, OLD],
        }),
      }).whatsNew
    ).toEqual({
      title: { key: "renderers.whatsNew.installed" },
      changes: [NEW, OLD],
    });
  });

  it("nothing to say: no disclosure (no notes sent, an update with nothing new, no bundle)", () => {
    // A control plane that sends no notes: nothing guessed for the update.
    expect(
      view({
        status: ours(V1),
        updates: updates({ installedChanges: [OLD], latestChanges: null }),
      }).whatsNew
    ).toBeNull();
    expect(
      view({
        status: ours(V1),
        updates: updates({ installedChanges: [OLD], latestChanges: [OLD] }),
      }).whatsNew
    ).toBeNull();
    expect(view({ status: ours(V2), updates: updates() }).whatsNew).toBeNull();
    expect(view({}).whatsNew).toBeNull();
  });

  it("a malformed note is dropped by the one reader, never drawn", () => {
    const state = readRenderersUpdates({
      slug: SYNAP_RENDERERS_SLUG,
      installedChanges: [OLD, { date: "today", summary: "x" }, "y"],
      latestChanges: "not a list",
    });
    expect(state?.installedChanges).toEqual([OLD]);
    expect(state?.latestChanges).toBeNull();
  });
});

describe("renderersCardView: refusals, whoever met them", () => {
  it("a refusal the pod's own pass recorded: worded by the install's map, with when", () => {
    const v = view({
      updates: updates({
        latestVersion: null,
        refusal: {
          reasonCode: "renderer_bundle_pod_not_live",
          message: "detail",
          at: "2026-11-23T11:50:00.000Z",
        },
      }),
    });
    expect(v.error).toEqual({
      line: { key: "renderers.refused.pod_not_live" },
      detail: "detail",
      byPassAt: "2026-11-23T11:50:00.000Z",
      enroll: false,
    });
  });

  it("…on an installed pod too", () => {
    const v = view({
      status: ours(V1),
      updates: updates({
        waitReason: "refused",
        refusal: {
          reasonCode: "renderer_bundle_pod_not_enrolled",
          message: "",
          at: "t",
        },
      }),
    });
    expect(v.error?.line.key).toBe("renderers.refused.pod_not_enrolled");
    expect(v.error?.enroll).toBe(true);
  });

  const NO_PLAN = {
    refusal: {
      reasonCode: "renderer_bundle_plan_required",
      message: "",
      at: "2026-11-23T11:50:00.000Z",
    },
  };
  const GIVES = { key: "renderers.plan.gives" };
  const UNKNOWN = { key: "renderers.plan.unknown" };
  const SEE_PLANS = { kind: "see-plans" };
  /** The pod runs the part every pod gets, not the full renderer. */
  const partOf = (version: string) => {
    const s = ours(version);
    return { ...s, bundle: { ...s.bundle!, part: "public" as const } };
  };

  it("Synap says no: what the full renderer gives and See plans, no alarm; Install waits in the menu", () => {
    for (const v of [
      view({ coverage: "no" }),
      // The pass already knew, before this page's own answer.
      view({
        coverage: "loading",
        updates: updates({ latestVersion: null, ...NO_PLAN }),
      }),
    ]) {
      expect(v.primary).toEqual(SEE_PLANS);
      expect(v.notes).toEqual([GIVES]);
      expect(v.overflow).toEqual(["install"]);
      expect(v.error).toBeNull();
    }
  });

  it("Synap gives no answer: it says so, plans first, Install one step away", () => {
    for (const status_ of [status(null), partOf(V2)]) {
      const v = view({
        status: status_,
        coverage: "unknown",
        updates: updates(),
      });
      expect(v.primary).toEqual(SEE_PLANS);
      expect(v.notes).toEqual([GIVES, UNKNOWN]);
      expect(v.overflow).toContain("install");
    }
  });

  it("while Synap is asked, no button is filled on a guess", () => {
    expect(view({ coverage: "loading" }).primary).toBeNull();
  });

  it("Install refused for want of a plan, just now: See plans, and the refusal said", () => {
    const v = view({
      last: { kind: "refused", refusal: "plan_required", detail: "d" },
    });
    expect(v.primary).toEqual(SEE_PLANS);
    expect(v.error?.line.key).toBe("renderers.refused.plan_required");
  });

  // Catches: back from paying, still sent to the plans by a ten-minute-old refusal.
  it("bought a second ago: Install, whatever the last pass was refused", () => {
    for (const status_ of [status(null), partOf(V1), partOf(V2)]) {
      const v = view({
        status: status_,
        coverage: "yes",
        updates: updates(NO_PLAN),
      });
      expect(v.primary).toEqual({ kind: "install" });
      expect(v.notes).not.toContainEqual(GIVES);
    }
    expect(view({ status: partOf(V2), updates: updates() }).notes).toEqual([
      { key: "renderers.plan.ready" },
    ]);
  });

  it("the public part with no plan: See plans, before Undo and Resume", () => {
    const v = view({
      status: partOf(V2),
      coverage: "no",
      updates: updates({ pausedAt: "2026-11-23T11:00:00.000Z" }),
      receipt: receipt(),
    });
    expect(v.primary).toEqual(SEE_PLANS);
    expect(v.overflow).toEqual(["install", "resume"]);
    expect(v.plansDoor).toBeNull();
  });

  it("the public part with no plan and an update waiting: Update, and the plans stay one click away", () => {
    const v = view({
      status: partOf(V1),
      coverage: "no",
      updates: updates(),
    });
    expect(v.primary).toEqual({ kind: "update", version: V2 });
    expect(v.notes).toContainEqual(GIVES);
    expect(v.plansDoor).toBe("see-plans");
  });

  it("the full renderer, its plan ended: See plans only when nothing else is offered", () => {
    const upToDate = view({
      status: ours(V2),
      coverage: "no",
      updates: updates(),
    });
    expect(upToDate.primary).toEqual(SEE_PLANS);
    expect(upToDate.notes).toEqual([GIVES]);
    const behind = view({
      status: ours(V1),
      coverage: "no",
      updates: updates(),
    });
    expect(behind.primary).toEqual({ kind: "update", version: V2 });
  });

  it("the full renderer, no answer from Synap: nothing about plans", () => {
    const v = view({
      status: ours(V2),
      coverage: "unknown",
      updates: updates(),
    });
    expect(v.primary).toBeNull();
    expect(v.notes).toEqual([]);
    expect(v.plansDoor).toBe("licence");
  });

  it("the pass's held first install reads as the install's refusal", () => {
    const v = view({
      updates: updates({
        hold: { version: V2, reason: "requires", detail: "d", at: "t" },
      }),
    });
    expect(v.error?.line.key).toBe("renderers.refused.needs_newer_pod");
  });

  it("this visit's failed act is worded: a typed refusal, a conflict, a plain failure", () => {
    const failed = (act: "update" | "undo" | "pause", err: unknown) => {
      const last: RenderersLast = {
        kind: "act-failed",
        act,
        failure: renderersActFailureOf(err),
        detail: "d",
      };
      return view({ status: ours(V1), updates: updates(), last }).error?.line
        .key;
    };
    expect(
      failed("update", {
        data: {
          code: "PRECONDITION_FAILED",
          reasonCode: "RENDERER_BUNDLE_REQUIRES_UNMET",
        },
      })
    ).toBe("renderers.refused.needs_newer_pod");
    expect(failed("update", { data: { code: "CONFLICT" } })).toBe(
      "renderers.update.conflict"
    );
    expect(failed("undo", { data: { code: "CONFLICT" } })).toBe(
      "renderers.undo.conflict"
    );
    expect(failed("undo", { data: { code: "PRECONDITION_FAILED" } })).toBe(
      "renderers.undo.expired"
    );
    expect(failed("pause", new Error("x"))).toBe("renderers.pause.failed");
    expect(failed("update", new Error("x"))).toBe("renderers.update.failedNow");
  });
});

describe("a failed update's reason", () => {
  const SENTENCE = "Version h-1 is no longer at the control plane.";
  const errorOf = (err: unknown, why: string | null) =>
    view({
      status: ours(V1),
      updates: updates(),
      last: {
        kind: "act-failed",
        act: "update",
        failure: renderersActFailureOf(err),
        detail: "d",
        why,
      },
    }).error;

  it("carries the pod's sentence for a typed reason this card has no words for", () => {
    const err = {
      message: SENTENCE,
      data: { code: "NOT_FOUND", reasonCode: "renderer_bundle_version_gone" },
    };
    expect(errorOf(err, typedRefusalWhyOf(err))?.why).toBe(SENTENCE);
  });

  it("carries none for an untyped failure, and never beside a worded one", () => {
    expect(errorOf(new Error("x"), null)?.why).toBeNull();
    expect(errorOf({ data: { code: "CONFLICT" } }, SENTENCE)?.why).toBeNull();
  });
});

describe("renderersRefusalOf", () => {
  const refusal = (reasonCode: unknown) =>
    renderersRefusalOf({
      message: "x",
      data: { code: "FORBIDDEN", reasonCode },
    });

  it("reads each typed refusal from error.data.reasonCode", () => {
    expect(refusal("renderer_bundle_plan_required")).toBe("plan_required");
    expect(refusal("renderer_bundle_pod_not_enrolled")).toBe(
      "pod_not_enrolled"
    );
    expect(refusal("renderer_bundle_no_control_plane")).toBe(
      "no_control_plane"
    );
    expect(refusal("renderer_bundle_insecure_control_plane")).toBe(
      "insecure_control_plane"
    );
    expect(refusal("renderer_bundle_pod_not_live")).toBe("pod_not_live");
    // A pod holds several packs (decision d69849d3): the one-set refusal is
    // gone, so its code reads as a plain failure.
    expect(refusal("RENDERER_HOST_SET_TAKEN")).toBe("failed");
  });

  it("anything untyped is a plain failure, never a guessed reason", () => {
    expect(refusal("SOMETHING_ELSE")).toBe("failed");
    expect(refusal(undefined)).toBe("failed");
    expect(renderersRefusalOf(new Error("network"))).toBe("failed");
    expect(renderersRefusalOf(null)).toBe("failed");
    expect(renderersRefusalOf({ data: null })).toBe("failed");
  });
});

describe("readRenderersUpdates", () => {
  it("an answer it does not know reads as nothing, never as up to date", () => {
    expect(readRenderersUpdates(null)).toBeNull();
    expect(readRenderersUpdates({ latestVersion: V2 })).toBeNull();
    const s = updates({
      hold: { version: V2, reason: "other", at: "t" },
      waitReason: "nonsense",
    });
    expect(s.read === "ok" && s.state?.hold).toBeNull();
    expect(s.read === "ok" && s.state?.waitReason).toBeNull();
  });
});

describe("every reason the pod's renderer install throws is worded", () => {
  const APP_ROOT = join(
    fileURLToPath(new URL(".", import.meta.url)),
    "../../../../.."
  );
  const SERVICES = join(APP_ROOT, "../../packages/api/src/services/renderers");
  const fetchSource = readFileSync(
    join(SERVICES, "official-renderer-bundle.ts"),
    "utf8"
  );
  const installSource = readFileSync(
    join(SERVICES, "install-renderer-bundle.ts"),
    "utf8"
  );
  // Every `renderer_bundle_*` reason the fetch declares (derived, not listed).
  const fetchReasons = [
    ...new Set(
      Array.from(
        fetchSource.matchAll(/"(renderer_bundle_[a-z_]+)"/g),
        (m) => m[1]
      )
    ),
  ];

  it("finds the fetch's reasons (non-vacuity)", () => {
    expect(fetchReasons).toContain("renderer_bundle_plan_required");
    expect(fetchReasons.length).toBeGreaterThanOrEqual(5);
  });

  it("maps each of them", () => {
    expect(fetchReasons.filter((r) => !WORDED_REASONS.includes(r))).toEqual([]);
  });

  it("maps the 'needs a newer pod' refusal the install throws", () => {
    for (const code of ["RENDERER_BUNDLE_REQUIRES_UNMET"]) {
      expect(installSource).toContain(`"${code}"`);
      expect(WORDED_REASONS).toContain(code);
    }
  });
});

describe("the page's words", () => {
  it("French holds every English key, each well formed", () => {
    expect(catalogProblems({ en, fr })).toEqual([]);
  });
});

describe("what Renderers puts in the place frame's Needs attention strip", () => {
  const ok = (v: string | null) =>
    ({ read: "ok", status: v ? ours(v) : status(null) }) as const;
  const keys = (input: Parameters<typeof renderersAttention>[0]) =>
    renderersAttention(input).map((a) => [a.key, a.tone, a.line.key]);
  const hold = (reason: string, version = V2) => ({
    hold: { version, reason, detail: "", at: "2026-11-23T11:00:00.000Z" },
  });

  it("says nothing while a read loads, or when nothing needs a person", () => {
    expect(keys({ status: { read: "loading" }, updates: updates() })).toEqual(
      []
    );
    expect(keys({ status: ok(V1), updates: { read: "loading" } })).toEqual([]);
    // An update that will apply on its own is not a person's job.
    expect(keys({ status: ok(V1), updates: updates() })).toEqual([]);
    expect(keys({ status: ok(V1), updates: { read: "forbidden" } })).toEqual(
      []
    );
  });

  it("names a read that failed: a failure is never 'nothing needs attention'", () => {
    expect(keys({ status: { read: "failed" }, updates: updates() })).toEqual([
      ["renderers.status", "unknown", "renderers.read.failed"],
    ]);
    expect(keys({ status: ok(V1), updates: { read: "failed" } })).toEqual([
      ["renderers.updates", "unknown", "renderers.updates.failed"],
    ]);
  });

  it("raises the pod's refused install or update, and a held newer version", () => {
    const refusal = {
      refusal: {
        reasonCode: "renderer_bundle_plan_required",
        message: "",
        at: "2026-11-23T11:00:00.000Z",
      },
    };
    expect(keys({ status: ok(V1), updates: updates(refusal) })).toEqual([
      ["renderers.refused", "down", "attention.refused"],
    ]);
    for (const reason of ["requires", "kit", "failed"]) {
      expect(
        keys({ status: ok(V1), updates: updates(hold(reason)) }),
        reason
      ).toEqual([["renderers.held", "stale", "attention.held"]]);
    }
    // Not installed yet: a held first install still needs a person.
    expect(
      keys({ status: ok(null), updates: updates(hold("requires")) })
    ).toEqual([["renderers.held", "stale", "attention.held"]]);
  });

  it("leaves out a version the person undid, a hold already installed, and another bundle", () => {
    expect(keys({ status: ok(V1), updates: updates(hold("undone")) })).toEqual(
      []
    );
    expect(keys({ status: ok(V2), updates: updates(hold("kit", V2)) })).toEqual(
      []
    );
    expect(
      keys({
        status: ok(V1),
        updates: updates({ slug: "someone-elses", ...hold("kit") }),
      })
    ).toEqual([]);
  });
});
