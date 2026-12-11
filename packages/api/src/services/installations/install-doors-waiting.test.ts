/**
 * Honest install doors and a visible wait (founder, 9 Dec 2026). His first
 * screen-recorder install sat `planned` with nothing explaining it: the
 * computer's switch ("Installs from the pod") was on, but its key did not
 * carry `host.runner`, so the host-job door refused every lease with a 403
 * and the install never moved.
 *
 * Rules out:
 *   - the doors reading the switch alone (a computer whose key cannot lease
 *     offered and accepted as able to install);
 *   - a revoked, inactive or expired key counted as carrying the scope;
 *   - a planned install shown with no why, or a why in the wrong order
 *     (the switch before the key before the runner);
 *   - a worker refused at the lease door for its key shown as "quiet" or
 *     "never asked" (10 Dec 2026: the pod believed a live key carried
 *     `host.runner` while the key the worker sent did not).
 */
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { pickComputerSpec } from "@synap-core/types/capability-manifest";
import {
  HOST_RUNNER_QUIET_SECONDS,
  installationWaiting,
  installRefusal,
  type ComputerRef,
  type WaitingComputer,
  type WaitingJobs,
} from "./installations.js";
import { computerChoices, computerRefusal } from "./request-installation.js";
import { liveKeyCarriesHostRunner } from "../machine-roster.js";

// Synap's media-ffmpeg definition: a tool that installs on a Mac.
const TOOL = pickComputerSpec(
  JSON.parse(
    readFileSync(
      resolve(
        dirname(fileURLToPath(import.meta.url)),
        "__fixtures__/media-ffmpeg.0.35.0.definition.json"
      ),
      "utf8"
    )
  ) as Record<string, unknown>
)!;

const mac = (over: Partial<ComputerRef> = {}): ComputerRef => ({
  id: "c-mac",
  ownerUserId: "person",
  name: "studio-mac.local",
  os: "darwin",
  arch: "arm64",
  installsFromPod: true,
  hostRunnerKey: true,
  ...over,
});

describe("a computer takes installs only when its switch AND a live key say so", () => {
  it("switch on, key carries it: it can take the tool", () => {
    expect(computerRefusal(TOOL, mac())).toBeNull();
    expect(computerChoices([mac()], TOOL)[0]).toMatchObject({
      canInstall: true,
    });
  });

  it("switch on, no key carries it: refused with its own reason and what to do", () => {
    const refusal = computerRefusal(TOOL, mac({ hostRunnerKey: false }));
    expect(refusal).toEqual({
      reason: "INSTALLS_KEY_MISSING",
      error:
        '"Installs from the pod" is on for studio-mac.local, but its key does not have the permission to install yet: press Repair on its page, or reconnect studio-mac.local.',
    });
    // The install form greys it with that why; the approval refuses it too
    // (the executor reads `installRefusal`).
    expect(
      computerChoices([mac({ hostRunnerKey: false })], TOOL)[0]
    ).toMatchObject({ canInstall: false, why: refusal!.error });
    expect(
      installRefusal({ manifest: TOOL }, mac({ hostRunnerKey: false }))
    ).toBe(refusal!.error);
  });

  it("switch off: the switch is named first, whatever the key", () => {
    expect(
      computerRefusal(
        TOOL,
        mac({ installsFromPod: false, hostRunnerKey: false })
      )?.reason
    ).toBe("INSTALLS_FROM_POD_OFF");
  });
});

describe("liveKeyCarriesHostRunner: only a live key counts", () => {
  const NOW = Date.parse("2026-12-09T12:00:00Z");
  const key = (over: Record<string, unknown> = {}) => ({
    isActive: true,
    expiresAt: new Date(NOW + 30 * 86_400_000),
    revokedAt: null as Date | null,
    scope: ["hub-protocol.read", "host.runner"],
    ...over,
  });

  it.each([
    ["a live key with the scope", [key()], true],
    ["a live key without it", [key({ scope: ["hub-protocol.read"] })], false],
    ["a revoked key with it", [key({ revokedAt: new Date(NOW - 1) })], false],
    ["an inactive key with it", [key({ isActive: false })], false],
    ["an expired key with it", [key({ expiresAt: new Date(NOW - 1) })], false],
    [
      "an expired key with it beside a live one without",
      [
        key({ expiresAt: new Date(NOW - 1) }),
        key({ scope: ["hub-protocol.read"] }),
      ],
      false,
    ],
    ["no key", [], false],
  ])("%s", (_what, keys, expected) => {
    expect(liveKeyCarriesHostRunner(keys, NOW)).toBe(expected);
  });
});

describe("installationWaiting: why a planned install has not started", () => {
  const NOW = new Date("2026-12-09T12:00:00Z");
  const planned = {
    status: "planned" as const,
    desiredState: "installed" as const,
  };
  const computer = (over: Partial<WaitingComputer> = {}): WaitingComputer => ({
    name: "studio-mac.local",
    installsFromPod: true,
    hostRunnerKey: true,
    hostRunnerSeenAt: new Date(NOW.getTime() - 60_000),
    hostRunnerRefusedAt: null,
    hostRunnerRefusedKeyHint: null,
    ...over,
  });
  // A planned install the reconciler queued: the case every reason below starts from.
  const jobs = (over: Partial<WaitingJobs> = {}): WaitingJobs => ({
    inFlight: false,
    queued: true,
    computerBusy: false,
    prerequisites: [],
    ...over,
  });
  const reason = (c: WaitingComputer, inFlight = false) =>
    installationWaiting(planned, c, jobs({ inFlight }), NOW)?.reason ?? null;

  it("each reason, in order: switch, key, never seen, quiet, queued", () => {
    expect(
      reason(
        computer({
          installsFromPod: false,
          hostRunnerKey: false,
          hostRunnerSeenAt: null,
        })
      )
    ).toBe("INSTALLS_OFF");
    expect(
      reason(computer({ hostRunnerKey: false, hostRunnerSeenAt: null }))
    ).toBe("INSTALLS_KEY_MISSING");
    expect(reason(computer({ hostRunnerSeenAt: null }))).toBe(
      "RUNNER_NEVER_SEEN"
    );
    expect(
      reason(
        computer({
          hostRunnerSeenAt: new Date(
            NOW.getTime() - (HOST_RUNNER_QUIET_SECONDS + 1) * 1000
          ),
        })
      )
    ).toBe("RUNNER_QUIET");
    expect(reason(computer())).toBe("QUEUED");
  });

  it("the sentences a person reads", () => {
    const at = (c: WaitingComputer) =>
      installationWaiting(planned, c, jobs(), NOW);
    expect(at(computer({ installsFromPod: false }))?.text).toBe(
      'studio-mac.local does not take installs: turn on "Installs from the pod" on its page.'
    );
    expect(at(computer({ hostRunnerSeenAt: null }))?.text).toBe(
      "studio-mac.local has not asked for its installs yet: check that Synap is running on it."
    );
    expect(
      at(computer({ hostRunnerSeenAt: new Date("2026-12-09T09:05:00Z") }))
    ).toEqual({
      reason: "RUNNER_QUIET",
      text: "studio-mac.local has not asked for work since 9 Dec 2026, 09:05 UTC: check that Synap is running on it.",
      since: "2026-12-09T09:05:00.000Z",
    });
    expect(at(computer())?.text).toBe(
      "Queued: studio-mac.local picks it up on its next pass."
    );
  });

  it("a runner seen within the quiet window is not quiet (its seen time is written every 5 min)", () => {
    expect(
      reason(
        computer({
          hostRunnerSeenAt: new Date(
            NOW.getTime() - (HOST_RUNNER_QUIET_SECONDS - 1) * 1000
          ),
        })
      )
    ).toBe("QUEUED");
  });

  it("no wait when a job of it is out, when it is not planned, or when it is being removed", () => {
    expect(reason(computer({ installsFromPod: false }), true)).toBeNull();
    expect(
      installationWaiting(
        { status: "installed", desiredState: "installed" },
        computer({ installsFromPod: false }),
        jobs(),
        NOW
      )
    ).toBeNull();
    expect(
      installationWaiting(
        { status: "planned", desiredState: "removed" },
        computer({ installsFromPod: false }),
        jobs(),
        NOW
      )
    ).toBeNull();
  });

  it("nothing queued is never 'Queued': it waits for its prerequisite, or says nothing is queued", () => {
    // nextJobFor queues nothing while a prerequisite (placement.requires) is not ready.
    expect(
      installationWaiting(
        planned,
        computer(),
        jobs({ queued: false, prerequisites: ["media-ffmpeg"] }),
        NOW
      )
    ).toEqual({
      reason: "PREREQUISITE",
      text: "It waits for media-ffmpeg on studio-mac.local: it starts once that is installed.",
      since: null,
    });
    expect(
      installationWaiting(planned, computer(), jobs({ queued: false }), NOW)
        ?.reason
    ).toBe("NOT_QUEUED");
    // The switch and the key still come first: they are what the person fixes.
    expect(
      installationWaiting(
        planned,
        computer({ hostRunnerKey: false }),
        jobs({ queued: false, prerequisites: ["media-ffmpeg"] }),
        NOW
      )?.reason
    ).toBe("INSTALLS_KEY_MISSING");
  });

  // Rules out (10 Dec 2026): the pod saying "has not asked for work since
  // 25 Nov" while the computer's worker asked every 30 s and was refused
  // for the key it sent.
  describe("KEY_REFUSED: its worker was refused for the key it sends", () => {
    const REFUSED = new Date("2026-12-09T11:40:00Z");

    it("a refusal newer than its last lease: KEY_REFUSED, naming the key, the computer, when, and what to do", () => {
      for (const seen of [new Date("2026-11-25T08:00:00Z"), null]) {
        expect(
          installationWaiting(
            planned,
            computer({
              hostRunnerSeenAt: seen,
              hostRunnerRefusedAt: REFUSED,
              hostRunnerRefusedKeyHint: "9f3a",
            }),
            jobs(),
            NOW
          )
        ).toEqual({
          reason: "KEY_REFUSED",
          text: "studio-mac.local tried to pick up its installs at 9 Dec 2026, 11:40 UTC with a key that does not have the permission to install (key …9f3a). Press Repair on its page; if it is still refused, reconnect it: run synap pods reconnect on studio-mac.local.",
          since: "2026-12-09T11:40:00.000Z",
        });
      }
    });

    it("a refusal older than its last lease is history: the usual reason", () => {
      const after = (seen: Date) =>
        reason(
          computer({
            hostRunnerSeenAt: seen,
            hostRunnerRefusedAt: REFUSED,
            hostRunnerRefusedKeyHint: "9f3a",
          })
        );
      expect(after(new Date(REFUSED.getTime() + 60_000))).toBe("RUNNER_QUIET");
      expect(after(new Date(NOW.getTime() - 60_000))).toBe("QUEUED");
    });

    it("after the switch and the missing key, before a prerequisite; no key id, no key hint", () => {
      const refused = {
        hostRunnerSeenAt: null,
        hostRunnerRefusedAt: REFUSED,
      };
      expect(reason(computer({ ...refused, installsFromPod: false }))).toBe(
        "INSTALLS_OFF"
      );
      expect(reason(computer({ ...refused, hostRunnerKey: false }))).toBe(
        "INSTALLS_KEY_MISSING"
      );
      const waits = installationWaiting(
        planned,
        computer(refused),
        jobs({ queued: false, prerequisites: ["media-ffmpeg"] }),
        NOW
      );
      expect(waits?.reason).toBe("KEY_REFUSED");
      expect(waits?.text).toContain(
        "with a key that does not have the permission to install. Press Repair"
      );
    });
  });

  it("a runner busy with another install is not quiet", () => {
    const long = computer({
      hostRunnerSeenAt: new Date(
        NOW.getTime() - (HOST_RUNNER_QUIET_SECONDS + 600) * 1000
      ),
    });
    expect(
      installationWaiting(planned, long, jobs({ computerBusy: true }), NOW)
    ).toEqual({
      reason: "QUEUED",
      text: "Queued: studio-mac.local is busy with another install and picks it up next.",
      since: null,
    });
    expect(installationWaiting(planned, long, jobs(), NOW)?.reason).toBe(
      "RUNNER_QUIET"
    );
  });
});
