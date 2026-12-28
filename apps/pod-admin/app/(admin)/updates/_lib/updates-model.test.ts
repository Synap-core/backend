import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  catalogProblems,
  createT,
  setAmbientCatalogLocale,
} from "@synap-core/types/i18n";
import { en, fr } from "./copy";

import {
  autoSubline,
  currentRelease,
  DISK_CLEAN_ACTION,
  diskCleanFor,
  hostLine,
  labCardView,
  outcomeView,
  parsePodUpdates,
  podUpdatesRefetchMs,
  shownAuto,
  shownChannel,
  reasonInWords,
  updateNowState,
  updateIssue,
  type HostView,
  type LastUpdate,
  type UpdateNowState,
  type UpdateOutcome,
} from "./updates-model";

const settings = { auto: true, channel: "stable", explicit: false };

function outcome(over: Partial<UpdateOutcome> = {}): UpdateOutcome {
  return {
    status: "succeeded",
    from: "v1.0.0",
    to: "v1.1.0",
    at: "2026-10-01T10:00:00Z",
    reason: null,
    dbRestored: false,
    ...over,
  };
}

const recorded = (over?: Partial<UpdateOutcome>): LastUpdate => ({
  kind: "recorded",
  outcome: outcome(over),
});

describe("parsePodUpdates", () => {
  it("reads a recorded outcome", () => {
    const view = parsePodUpdates({
      settings,
      canEdit: true,
      lastUpdate: { read: "ok", outcome: { ...outcome(), updateId: "x" } },
    });
    expect(view?.settings).toEqual({ auto: true, channel: "stable" });
    expect(view?.canEdit).toBe(true);
    expect(view?.lastUpdate).toEqual({ kind: "recorded", outcome: outcome() });
  });

  it("tells 'never updated' from 'could not read'", () => {
    const base = { settings, canEdit: false };
    expect(
      parsePodUpdates({ ...base, lastUpdate: { read: "absent" } })?.lastUpdate
    ).toEqual({ kind: "none" });
    expect(
      parsePodUpdates({ ...base, lastUpdate: { read: "failed", error: "x" } })
        ?.lastUpdate
    ).toEqual({ kind: "unreadable" });
  });

  it("is not editable unless the pod says so", () => {
    const view = parsePodUpdates({
      settings,
      lastUpdate: { read: "absent" },
    });
    expect(view?.canEdit).toBe(false);
  });

  it("refuses a body that is not the contract instead of defaulting", () => {
    expect(parsePodUpdates(null)).toBeNull();
    expect(
      parsePodUpdates({ settings: null, lastUpdate: { read: "absent" } })
    ).toBeNull();
    expect(
      parsePodUpdates({
        settings: { auto: "yes", channel: "stable" },
        lastUpdate: { read: "absent" },
      })
    ).toBeNull();
    expect(
      parsePodUpdates({
        settings: { auto: true, channel: "nightly" },
        lastUpdate: { read: "absent" },
      })
    ).toBeNull();
  });
});

describe("outcomeView", () => {
  it("applied is healthy and does not need the owner", () => {
    const v = outcomeView(outcome());
    expect(v).toMatchObject({
      token: "applied",
      kind: "healthy",
      didNotLand: false,
      reason: null,
    });
    expect(v.sentence).toBe("Updated to v1.1.0.");
  });

  it("rolled back names where the pod is and the database", () => {
    const v = outcomeView(
      outcome({
        status: "rolled_back",
        reason: "backend migration failed",
        dbRestored: true,
      })
    );
    expect(v).toMatchObject({ token: "rolled_back", kind: "stale" });
    expect(v.didNotLand).toBe(true);
    expect(v.sentence).toContain("went back to v1.0.0");
    expect(v.sentence).toContain("database was restored");
    expect(v.reason).toBe("A database change in the new release failed.");
  });

  it("a failed rollback is down and names who must look, never a command", () => {
    const v = outcomeView(outcome({ status: "rollback_failed" }));
    expect(v).toMatchObject({ kind: "down", didNotLand: true });
    expect(v.sentence).toContain("the person who runs its server");
    expect(v.sentence).not.toMatch(/check the machine|run |synap /i);
  });

  it("aborted changed nothing, so it is not a task", () => {
    const v = outcomeView(
      outcome({ status: "aborted", reason: "not enough disk" })
    );
    expect(v.didNotLand).toBe(false);
    expect(v.reason).toBe("There wasn't enough free disk space.");
  });

  it("already on the release is up to date, not an unknown outcome", () => {
    const v = outcomeView(
      outcome({ status: "noop", from: "v1.1.0", to: "v1.1.0" })
    );
    expect(v).toMatchObject({
      token: "up_to_date",
      kind: "healthy",
      didNotLand: false,
    });
    expect(v.sentence).toBe("Already on v1.1.0; nothing needed to change.");
  });

  it("shows an unknown status as itself, never as success", () => {
    const v = outcomeView(outcome({ status: "paused" }));
    expect(v).toMatchObject({
      token: "other",
      kind: "unknown",
      label: "paused",
    });
  });
});

describe("reasonInWords", () => {
  it("falls back to the recorded string when it is unknown", () => {
    expect(reasonInWords("something new")).toBe("something new");
    expect(reasonInWords(null)).toBeNull();
  });

  it("covers the engine's rollback reasons", () => {
    expect(
      reasonInWords("the new backend image failed its canary health check")
    ).toBe("The new version didn't pass its health check.");
    expect(reasonInWords("below minFrom 0042")).toContain(
      "earlier release first"
    );
  });
});

describe("currentRelease", () => {
  it("is the target after an applied update", () => {
    expect(currentRelease(recorded())).toBe("v1.1.0");
  });

  it("is the release asked for when the pod was already on it", () => {
    expect(
      currentRelease(recorded({ status: "noop", from: "v1.1.0", to: "v1.1.0" }))
    ).toBe("v1.1.0");
  });

  it("is the previous release after a rollback or an abort", () => {
    expect(currentRelease(recorded({ status: "rolled_back" }))).toBe("v1.0.0");
    expect(currentRelease(recorded({ status: "aborted" }))).toBe("v1.0.0");
  });

  it("is unknown when it cannot be proved", () => {
    expect(currentRelease(recorded({ status: "rollback_failed" }))).toBeNull();
    expect(currentRelease(recorded({ status: "failed" }))).toBeNull();
    expect(currentRelease({ kind: "none" })).toBeNull();
    expect(currentRelease({ kind: "unreadable" })).toBeNull();
  });
});

describe("updateIssue", () => {
  it("raises a rollback as stale with the reason", () => {
    expect(
      updateIssue(
        recorded({ status: "rolled_back", reason: "image pull failed" })
      )
    ).toEqual({
      kind: "stale",
      headline: "The last update was rolled back",
      secondary: "The new release's images couldn't be downloaded.",
    });
  });

  it("raises a failure as down", () => {
    expect(updateIssue(recorded({ status: "failed" }))?.kind).toBe("down");
    expect(updateIssue(recorded({ status: "rollback_failed" }))).toMatchObject({
      kind: "down",
      headline: "The last update failed and could not roll back",
    });
  });

  it("stays quiet for applied, aborted, unknown and unreadable", () => {
    expect(updateIssue(recorded())).toBeNull();
    expect(updateIssue(recorded({ status: "aborted" }))).toBeNull();
    expect(updateIssue({ kind: "none" })).toBeNull();
    expect(updateIssue({ kind: "unreadable" })).toBeNull();
  });
});

describe("updateNowState: the Update now button's line", () => {
  const ok = (
    status: "done" | "refused" | "failed",
    detail: string | null
  ) => ({
    pending: null,
    last: {
      read: "ok" as const,
      result: {
        action: "update-now",
        status,
        detail,
        finishedAt: "2026-12-22T10:00:00Z",
      },
    },
  });

  it("follows the host door: waiting, busy with another action, started", () => {
    expect(updateNowState(null)).toEqual({ kind: "idle" });
    expect(
      updateNowState({
        pending: { action: "update-now" },
        last: { read: "absent" },
      })
    ).toEqual({ kind: "waiting" });
    expect(
      updateNowState({
        pending: { action: "prune-build-cache" },
        last: { read: "absent" },
      })
    ).toEqual({ kind: "busy" });
    expect(updateNowState(ok("done", "update … requested"))).toEqual({
      kind: "started",
      at: "2026-12-22T10:00:00Z",
    });
  });

  it("says why the server refused, from its fixed words", () => {
    const reason = (d: string | null) => {
      const s = updateNowState(ok("refused", d));
      return s.kind === "refused" ? s.reason : null;
    };
    expect(
      reason(
        "this server's operator has pinned its release (state/update-policy.json): no update starts from here"
      )
    ).toBe("pinned");
    expect(reason("an update is already waiting to start")).toBe("waiting");
    expect(
      reason(
        "this server follows the 'source' channel, which is not updated from pod admin"
      )
    ).toBe("channel");
    expect(
      reason(
        "this server's update policy (state/update-policy.json) is not valid, so no update starts from here"
      )
    ).toBe("policy");
    expect(reason(null)).toBe("other");
  });

  it("another action's answer is not this button's", () => {
    const other = ok("done", null);
    other.last.result.action = "prune-old-images";
    expect(updateNowState(other)).toEqual({ kind: "idle" });
  });
});

// ─── The host's own timer, in one line ───────────────────────────────────────

const hostOk = {
  read: "ok",
  checkedAt: "2026-12-11T10:00:00Z",
  timer: "enabled",
  effective: {
    auto: true,
    channel: "stable",
    window: "03:00-05:00",
    pinned: false,
  },
  source: { auto: "pod", channel: "pod", window: "default", pinned: "default" },
  operator: "absent",
  pod: { read: "ok", auto: true, channel: "stable", explicit: true },
};

function viewWith(host: unknown, settingsOver: Record<string, unknown> = {}) {
  const view = parsePodUpdates({
    settings: { ...settings, explicit: true, ...settingsOver },
    canEdit: true,
    lastUpdate: { read: "absent" },
    ...(host === undefined ? {} : { host }),
  });
  if (!view) throw new Error("fixture is not the contract");
  return view;
}

function hostOf(over: Record<string, unknown>): Record<string, unknown> {
  const h = hostOk as Record<string, unknown>;
  const merge = (a: unknown, b: unknown) => ({
    ...(a as object),
    ...(b as object),
  });
  return {
    ...h,
    ...over,
    ...(over.pod ? { pod: merge(h.pod, over.pod) } : {}),
    ...(over.source ? { source: merge(h.source, over.source) } : {}),
    ...(over.effective
      ? { effective: merge(h.effective, over.effective) }
      : {}),
  };
}

describe("parsePodUpdates host", () => {
  it("a missing host reads unknown, never off", () => {
    const view = viewWith(undefined);
    expect(view.host).toEqual({ kind: "unknown" } satisfies HostView);
    expect(hostLine(view)).toMatchObject({ token: "unknown", mark: null });
  });

  it("an unreadable host is not an absent one", () => {
    expect(viewWith({ read: "unreadable", detail: "EACCES" }).host).toEqual({
      kind: "unreadable",
    });
    expect(viewWith({ read: "absent" }).host).toEqual({ kind: "absent" });
    expect(hostLine(viewWith({ read: "unreadable", detail: "x" }))?.token).toBe(
      "unreadable"
    );
    expect(hostLine(viewWith({ read: "absent" }))?.token).toBe("absent");
  });

  it("a report that is not the contract is unreadable, and the raw detail is dropped", () => {
    const view = viewWith({ ...hostOk, timer: "sideways" });
    expect(view.host).toEqual({ kind: "unreadable" });
    expect(
      JSON.stringify(viewWith({ read: "unreadable", detail: "EACCES" }))
    ).not.toContain("EACCES");
  });
});

describe("hostLine", () => {
  it("on: nightly window and the channel's label from what the host will use", () => {
    expect(hostLine(viewWith(hostOk))).toMatchObject({
      token: "on",
      mark: "scheduled",
      kind: "healthy",
      params: { window: "03:00-05:00", channel: "Stable" },
    });
  });

  it("an empty window is trimmed so the sentence can drop its clause", () => {
    const line = hostLine(viewWith(hostOf({ effective: { window: "  " } })));
    expect(line?.params.window).toBe("");
  });

  it("setting on but the timer off: attention and a door to the manual update, never a server command", () => {
    // The host writes its report after heal tried to turn the timer on
    // (`synap` _heal_auto_update_converge), whether the owner chose auto on
    // or it is the pod's default: a timer still off is the server's problem.
    for (const explicit of [true, false]) {
      for (const timer of ["disabled", "not-installed"]) {
        const line = hostLine(viewWith(hostOf({ timer }), { explicit }));
        expect(line).toMatchObject({
          token: "timerOff",
          mark: "notRunning",
          kind: "down",
          door: "update-now",
        });
        expect(line).not.toHaveProperty("installCommand");
      }
    }
  });

  it("the timer-off line names the operator only on a pod linked to the Control Plane", () => {
    const withLink = (cpLinked: unknown) => {
      const view = parsePodUpdates({
        settings: { ...settings, explicit: true },
        canEdit: true,
        lastUpdate: { read: "absent" },
        host: hostOf({ timer: "disabled" }),
        cpLinked,
      });
      if (!view) throw new Error("fixture is not the contract");
      return view;
    };
    expect(hostLine(withLink(true))?.token).toBe("timerOffLinked");
    for (const v of [false, undefined, "yes", 1, null]) {
      const line = hostLine(withLink(v));
      expect(line?.token, String(v)).toBe("timerOff");
      expect(line?.door).toBe("update-now");
    }
  });

  it("a timer that cannot run says so, with the same door", () => {
    for (const timer of ["masked", "no-systemd", "other"]) {
      expect(hostLine(viewWith(hostOf({ timer })))).toMatchObject({
        token: "timerInactive",
        door: "update-now",
      });
    }
  });

  it("an untouched pod whose server keeps the timer masked is calm, never a warning", () => {
    for (const timer of ["masked", "no-systemd"]) {
      expect(
        hostLine(viewWith(hostOf({ timer }), { explicit: false }))
      ).toMatchObject({
        token: "hostOff",
        mark: "notScheduled",
        kind: "stale",
      });
    }
    expect(hostLine(viewWith(hostOf({}), { explicit: false }))).toMatchObject({
      token: "on",
      mark: "scheduled",
    });
  });

  it("a choice the host has not picked up is 'waiting', even while its timer is off", () => {
    expect(
      hostLine(
        viewWith(
          hostOf({
            timer: "disabled",
            pod: { read: "absent", auto: null, channel: null },
          })
        )
      )
    ).toMatchObject({ token: "pending", mark: "waiting" });
  });

  it("the server's own policy is its own mark, not 'waiting', and locks the controls", () => {
    const off = hostLine(
      viewWith(
        hostOf({
          source: { auto: "operator" },
          effective: { auto: false },
          timer: "disabled",
        })
      )
    );
    expect(off).toMatchObject({
      token: "overrideOff",
      mark: "serverDecides",
      overridden: true,
    });
    expect(off?.mark).not.toBe("waiting");
    expect(off?.kind).not.toBe("stale");
    const on = hostLine(viewWith(hostOf({ source: { channel: "operator" } })));
    expect(on).toMatchObject({
      token: "overrideOn",
      mark: "serverDecides",
      overridden: true,
    });
    expect(hostLine(viewWith(hostOk))?.overridden).toBe(false);
  });

  it("shows the effective channel and switch when the server decides", () => {
    const view = viewWith(
      hostOf({
        source: { channel: "operator" },
        effective: { channel: "fast", auto: false },
      }),
      { channel: "stable", auto: true }
    );
    expect(shownChannel(view)).toBe("fast");
    expect(shownAuto(view)).toBe(false);
    // Not overridden: the owner's own setting is what is shown.
    const own = viewWith(hostOf({ effective: { channel: "fast" } }), {
      channel: "stable",
    });
    expect(shownChannel(own)).toBe("stable");
    // A server channel we do not know falls back to the setting, never a raw token.
    const odd = viewWith(
      hostOf({
        source: { channel: "operator" },
        effective: { channel: "nightly" },
      })
    );
    expect(shownChannel(odd)).toBe("stable");
  });

  it("not applied yet: the host's copy differs from the owner's choice", () => {
    expect(
      hostLine(viewWith(hostOf({ pod: { channel: "fast" } })))
    ).toMatchObject({ token: "pending", mark: "waiting" });
    expect(
      hostLine(
        viewWith(hostOf({ pod: { read: "absent", auto: null, channel: null } }))
      )?.token
    ).toBe("pending");
    expect(
      hostLine(
        viewWith(hostOf({ pod: { channel: "fast" } }), { explicit: false })
      )?.token
    ).not.toBe("pending");
  });

  it("a failed read has its own mark and a next step, apart from 'not reported yet'", () => {
    const failed = hostLine(viewWith({ read: "unreadable", detail: "x" }));
    expect(failed).toMatchObject({
      token: "unreadable",
      mark: "unreadable",
      kind: "down",
      door: "update-now",
    });
    const absent = hostLine(viewWith({ read: "absent" }));
    expect(absent).toMatchObject({
      token: "absent",
      mark: "notReportedYet",
      kind: "unknown",
    });
    expect(failed?.mark).not.toBe(absent?.mark);
    // A report that is not the contract is a failed read too.
    expect(hostLine(viewWith({ ...hostOk, timer: "sideways" }))?.mark).toBe(
      "unreadable"
    );
  });

  it("a settings file the host cannot parse is a failed read, never 'on'", () => {
    expect(
      hostLine(
        viewWith(
          hostOf({ pod: { read: "invalid", auto: null, channel: null } })
        )
      )
    ).toMatchObject({ token: "unreadable", mark: "unreadable" });
  });

  it("an old pod has no pill at all", () => {
    expect(hostLine(viewWith(undefined))).toMatchObject({
      token: "unknown",
      mark: null,
    });
  });

  it("says nothing when the setting is off and the host agrees", () => {
    expect(
      hostLine(
        viewWith(hostOf({ effective: { auto: false }, pod: { auto: false } }), {
          auto: false,
        })
      )
    ).toBeNull();
  });
});

describe("autoSubline: never opposes the host line", () => {
  it("says 'installed as they come' only when the host will do it", () => {
    expect(autoSubline(viewWith(hostOk))).toBe("on");
  });

  it("states only the owner's setting when the host does not follow it", () => {
    for (const timer of ["disabled", "masked"]) {
      expect(autoSubline(viewWith(hostOf({ timer })))).toBe("intentOn");
    }
    expect(
      autoSubline(viewWith(hostOf({ timer: "disabled" }), { explicit: false }))
    ).toBe("intentOn");
    expect(autoSubline(viewWith({ read: "unreadable" }))).toBe("intentOn");
    expect(autoSubline(viewWith({ read: "absent" }))).toBe("intentOn");
    expect(autoSubline(viewWith(undefined))).toBe("intentOn");
    expect(autoSubline(viewWith(hostOf({ pod: { channel: "fast" } })))).toBe(
      "intentOn"
    );
  });

  it("is absent when the server's own policy decides", () => {
    expect(
      autoSubline(viewWith(hostOf({ source: { auto: "operator" } })))
    ).toBeNull();
  });

  it("an owner who switched it off is told so, and 'off' only when the host agrees", () => {
    expect(
      autoSubline(
        viewWith(hostOf({ effective: { auto: false }, pod: { auto: false } }), {
          auto: false,
        })
      )
    ).toBe("off");
    expect(autoSubline(viewWith({ read: "absent" }, { auto: false }))).toBe(
      "intentOff"
    );
  });
});

describe("podUpdatesRefetchMs", () => {
  it("polls only while the host has not picked a change up", () => {
    expect(
      podUpdatesRefetchMs(viewWith(hostOf({ pod: { channel: "fast" } })))
    ).toBe(30_000);
    expect(podUpdatesRefetchMs(viewWith(hostOk))).toBe(false);
    expect(podUpdatesRefetchMs(undefined)).toBe(false);
  });
});

describe("the host line's words", () => {
  const keys = Object.keys(en).filter((k) => k.startsWith("auto."));
  const tEn = createT("en", { en, fr });
  const tFr = createT("fr", { en, fr });

  it("has English and French for every key, with the same arguments", () => {
    expect(keys.length).toBeGreaterThan(20);
    expect(catalogProblems({ en, fr })).toEqual([]);
  });

  it("says the window and channel in both languages", () => {
    expect(
      tEn("auto.host.on", { window: "03:00-05:00", channel: "Stable" })
    ).toBe(
      "This server updates nightly 03:00-05:00 (server time) on the Stable channel."
    );
    expect(
      tFr("auto.host.on", { window: "03:00-05:00", channel: "Stable" })
    ).toContain("03:00-05:00");
    expect(tEn("auto.host.onNoWindow", { channel: "Stable" })).not.toContain(
      "()"
    );
  });

  it("never blames the owner's setting, and keeps the command out of prose", () => {
    for (const k of keys) {
      const text = `${en[k as keyof typeof en]} ${fr[k as keyof typeof fr]}`;
      expect(text).not.toMatch(
        /whatever this setting|quel que soit ce réglage/
      );
      expect(text).not.toContain("sudo synap");
    }
  });

  // Founder, 21 Dec 2026: an owner or client never has to go on the server
  // and type a command. The Auto-update card never asks for one.
  it("never asks the owner to run a command on the server, anywhere on the page", () => {
    // Every key of the page, not only the Auto-update card's.
    for (const k of Object.keys(en)) {
      const text = `${en[k as keyof typeof en]} ${fr[k as keyof typeof fr]}`;
      expect(text, k).not.toMatch(
        /run this|à lancer sur|sudo |synap (units|update|doctor)|by hand|vous-même|in a terminal|dans un terminal|on the server:|edit the policy on the server|modifiez la politique sur le serveur|check the server|vérifiez le serveur|from the machine hosting/i
      );
    }
    // Linked to the Control Plane: its poll notifies the operator. Unlinked:
    // the pod promises nothing and points to the button.
    expect(en["auto.host.timerOffLinked"]).toContain(
      "Your Synap operator is notified automatically."
    );
    expect(fr["auto.host.timerOffLinked"]).toContain("prévenu automatiquement");
    expect(en["auto.host.timerOff"]).not.toContain("operator");
    expect(en["auto.host.timerOff"]).toContain("Update now");
    expect(fr["auto.host.timerOff"]).not.toContain("opérateur");
  });

  it("uses one French register for updating by hand", () => {
    for (const k of keys) {
      expect(fr[k as keyof typeof fr]).not.toContain("à la main");
    }
  });
});

describe("an update that stopped for lack of disk offers the clean door", () => {
  const rec = (status: string, reason: string | null): LastUpdate => ({
    kind: "recorded",
    outcome: {
      status,
      from: null,
      to: null,
      at: null,
      reason,
      dbRestored: false,
    },
  });

  it("offers prune-old-images, the action Pod health already has", () => {
    expect(DISK_CLEAN_ACTION).toBe("prune-old-images");
    expect(diskCleanFor(rec("aborted", "not enough disk: 2GB free"))).toBe(
      "prune-old-images"
    );
  });

  it("offers nothing for any other outcome", () => {
    expect(diskCleanFor(rec("aborted", "image pull failed"))).toBeNull();
    expect(diskCleanFor(rec("aborted", null))).toBeNull();
    expect(diskCleanFor(rec("succeeded", "not enough disk"))).toBeNull();
    expect(diskCleanFor({ kind: "none" })).toBeNull();
    expect(diskCleanFor({ kind: "unreadable" })).toBeNull();
  });
});

describe("the last update's sentences in French", () => {
  it("says the outcome, its reason and Home's line in French", () => {
    setAmbientCatalogLocale("fr");
    try {
      const failed = recorded({
        status: "rolled_back",
        reason: "image pull failed",
        dbRestored: true,
      });
      const v = outcomeView(
        outcome({ status: "rolled_back", dbRestored: true })
      );
      expect(v.sentence).toContain("le pod est revenu à v1.0.0");
      expect(v.sentence).toContain("base de données a été restaurée");
      expect(updateIssue(failed)).toMatchObject({
        headline: "La dernière mise à jour a été annulée",
        secondary:
          "Impossible de télécharger les images de la nouvelle version.",
      });
    } finally {
      setAmbientCatalogLocale("en");
    }
  });
});

// ─── The lab's one card ──────────────────────────────────────────────────────

describe("labCardView: a lab pod's Updates page is one card", () => {
  const idle: UpdateNowState = { kind: "idle" };
  const labView = (
    over: {
      lab?: boolean;
      channelSource?: "chosen" | "default";
      channel?: string;
      auto?: boolean;
      last?: Record<string, unknown>;
    } = {}
  ) => {
    const view = parsePodUpdates({
      settings: {
        auto: over.auto ?? true,
        channel: over.channel ?? "fast",
        explicit: over.channelSource === "chosen",
      },
      canEdit: true,
      lastUpdate: over.last ?? {
        read: "ok",
        outcome: { ...outcome({ at: "2026-12-25T14:05:00Z" }), updateId: "x" },
      },
      lab: over.lab ?? true,
      channelSource: over.channelSource ?? "default",
    });
    if (!view) throw new Error("fixture is not the contract");
    return view;
  };
  const failedLast = {
    read: "ok",
    outcome: { ...outcome({ status: "failed", reason: "image pull failed" }) },
  };

  it("lab + default channel: up to date, the lab sentence, Update now quiet", () => {
    const card = labCardView(labView(), idle);
    expect(card).toMatchObject({
      state: "upToDate",
      kind: "healthy",
      statusKey: "lab.status.upToDate",
      at: "2026-12-25T14:05:00Z",
      summaryKey: "lab.summary.fast",
      channelLine: "default",
      channel: "fast",
      updateNowPrimary: false,
    });
    const t = createT("en", { en, fr });
    expect(t("lab.summary.fast")).toBe(
      "This lab installs every new build within minutes."
    );
    expect(t("lab.channel.default")).toBe(
      "Set for you because this is a lab: new work reaches it the same hour it is merged."
    );
    expect(t("lab.now.hint")).toBe(
      "Rarely needed: each new build arrives on its own. Use it if an update failed."
    );
  });

  it("lab + a person chose stable: says tested releases were chosen, not the default line", () => {
    const card = labCardView(
      labView({ channel: "stable", channelSource: "chosen" }),
      idle
    );
    expect(card).toMatchObject({
      channelLine: "chosenStable",
      summaryKey: "lab.summary.stable",
      channel: "stable",
    });
    const t = createT("en", { en, fr });
    expect(t("lab.channel.chosenStable")).toContain(
      "You chose tested releases"
    );
    const fast = labCardView(
      labView({ channel: "fast", channelSource: "chosen" }),
      idle
    );
    expect(fast?.channelLine).toBe("chosenFast");
  });

  it("lab + a failed update: Update now becomes the primary move", () => {
    const card = labCardView(labView({ last: failedLast }), idle);
    expect(card).toMatchObject({
      state: "failed",
      kind: "down",
      updateNowPrimary: true,
    });
    // The server could not start Update now: also a failure, until a later outcome.
    const refused = labCardView(labView(), {
      kind: "refused",
      at: "2026-12-25T15:00:00Z",
      reason: "other",
    });
    expect(refused?.updateNowPrimary).toBe(true);
    const stale = labCardView(labView(), {
      kind: "refused",
      at: "2026-12-25T13:00:00Z",
      reason: "other",
    });
    expect(stale?.state).toBe("upToDate");
  });

  it("lab + Update now asked or started: updating, never up to date", () => {
    expect(labCardView(labView(), { kind: "waiting" })?.state).toBe("updating");
    expect(
      labCardView(labView(), { kind: "started", at: "2026-12-25T15:00:00Z" })
        ?.state
    ).toBe("updating");
    expect(
      labCardView(labView(), { kind: "started", at: "2026-12-25T10:00:00Z" })
        ?.state
    ).toBe("upToDate");
  });

  it("an unreadable record is not 'up to date'; automatic updates off say so", () => {
    expect(
      labCardView(labView({ last: { read: "failed", error: "x" } }), idle)
    ).toMatchObject({ state: "unreadable", kind: "unknown" });
    expect(labCardView(labView({ auto: false }), idle)).toMatchObject({
      summaryKey: "lab.summary.autoOff",
      channelLine: null,
    });
  });

  it("non-lab (or an older pod that does not say): no lab card, the three cards stay", () => {
    expect(labCardView(labView({ lab: false }), idle)).toBeNull();
    const old = parsePodUpdates({
      settings,
      canEdit: true,
      lastUpdate: { read: "absent" },
    });
    expect(old).toMatchObject({ lab: false, channelChosen: false });
    expect(labCardView(old!, idle)).toBeNull();
    // The page branches on `lab` and otherwise renders the original three.
    const page = readFileSync(
      fileURLToPath(new URL("../page.tsx", import.meta.url)),
      "utf8"
    );
    expect(page).toMatch(
      /q\.data\.lab \? \([\s\S]*?<LabCard[\s\S]*?\) : \([\s\S]*?<ReleaseCard[\s\S]*?<AutoUpdateCard[\s\S]*?<UpdateNowCard/
    );
  });

  it("the lab sentences exist in French and the catalogs agree", () => {
    expect(catalogProblems({ en, fr })).toEqual([]);
    const t = createT("fr", { en, fr });
    expect(t("lab.summary.fast")).toContain("labo");
    expect(t("lab.change")).toBe("Changer la fréquence");
  });
});
