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
 *     (the switch before the key before the runner).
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
  name: "MacBook-Pro-de-Antoine.local",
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
        "Installs from the pod is on for MacBook-Pro-de-Antoine.local, but its key does not carry it yet: turn the switch off and on again in pod admin › Computers, or reconnect the computer.",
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
    name: "MacBook-Pro-de-Antoine.local",
    installsFromPod: true,
    hostRunnerKey: true,
    hostRunnerSeenAt: new Date(NOW.getTime() - 60_000),
    ...over,
  });
  const reason = (c: WaitingComputer, inFlight = false) =>
    installationWaiting(planned, c, inFlight, NOW)?.reason ?? null;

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
      installationWaiting(planned, c, false, NOW);
    expect(at(computer({ installsFromPod: false }))?.text).toBe(
      "This computer does not take installs: turn on Installs from the pod."
    );
    expect(at(computer({ hostRunnerSeenAt: null }))?.text).toBe(
      "The computer has not asked for its installs yet: is synap worker running on it?"
    );
    expect(
      at(computer({ hostRunnerSeenAt: new Date("2026-12-09T09:05:00Z") }))
    ).toEqual({
      reason: "RUNNER_QUIET",
      text: "The computer has not asked for work since 9 Dec 2026, 09:05 UTC.",
      since: "2026-12-09T09:05:00.000Z",
    });
    expect(at(computer())?.text).toBe(
      "Queued: the computer picks it up on its next pass."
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
        false,
        NOW
      )
    ).toBeNull();
    expect(
      installationWaiting(
        { status: "planned", desiredState: "removed" },
        computer({ installsFromPod: false }),
        false,
        NOW
      )
    ).toBeNull();
  });
});
