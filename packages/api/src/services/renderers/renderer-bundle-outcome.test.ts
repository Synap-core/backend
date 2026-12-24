/**
 * The renderer-bundle outcome report (plan fcd104ef §4.E): what the pod
 * sends its control plane after an install attempt, and that it never
 * throws.
 *   - POST /internal/renderer-bundles/:slug/:version/outcome with the
 *     pod-signed `renderers` token, numbers and codes only;
 *   - skipped (nothing sent) with no control plane, a plain-http one, or no
 *     pod-signed credential;
 *   - a CP that answers non-2xx (404 before the route exists), times out or
 *     cannot be reached resolves `failed`, never rejects;
 *   - the reason code is a machine code, never a message.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

const h = vi.hoisted(() => ({
  base: "https://cp.test" as string | null,
  auth: null as null | Record<string, unknown>,
  authThrows: false,
}));

vi.mock("@synap/database", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  podCpAuthHeaders: async () => {
    if (h.authThrows) throw new Error("no key");
    return h.auth;
  },
}));
vi.mock("@synap-core/core/control-plane-url", () => ({
  controlPlaneBaseUrl: () => h.base,
}));

import { TRPCError } from "@trpc/server";
import {
  rendererBundleFailureMessage,
  rendererBundleOutcomeBody,
  rendererBundleReasonCode,
  reportRendererBundleOutcome,
  type RendererBundleOutcomeReport,
} from "./renderer-bundle-outcome.js";

const POD_JWT = {
  via: "pod-jwt",
  headers: { Authorization: "Bearer pod.jwt" },
  bearer: "pod.jwt",
};
const SUMMARY = {
  outcome: "installed" as const,
  phasesMs: { fetch: 120, parse: 40, admit: 150, writes: 900 },
  totalMs: 1300,
  eventLoopMaxDelayMs: 310,
  eventLoopP99DelayMs: 25,
};
const REPORT: RendererBundleOutcomeReport = {
  slug: "synap-renderers",
  version: "h-0123456789ab",
  phase: "installed",
  appliedBy: "automatic",
  fromVersion: "h-ba9876543210",
  setSha256: "a".repeat(64),
  summary: SUMMARY,
};

const fetchMock = vi.fn();
beforeEach(() => {
  h.base = "https://cp.test";
  h.auth = POD_JWT;
  h.authThrows = false;
  fetchMock.mockReset();
  fetchMock.mockResolvedValue(new Response("{}", { status: 202 }));
  vi.stubGlobal("fetch", fetchMock);
  // The build sha is read from the environment: none unless a test sets it.
  vi.stubEnv("SYNAP_GIT_SHA", "");
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("reportRendererBundleOutcome", () => {
  it("posts numbers and codes to the version's outcome route with the pod-signed token", async () => {
    expect(await reportRendererBundleOutcome(REPORT)).toBe("sent");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0]! as [string, RequestInit];
    expect(url).toBe(
      "https://cp.test/internal/renderer-bundles/synap-renderers/h-0123456789ab/outcome"
    );
    expect(init.method).toBe("POST");
    expect(init.headers).toEqual({
      Authorization: "Bearer pod.jwt",
      "Content-Type": "application/json",
    });
    expect(JSON.parse(init.body as string)).toEqual({
      phase: "installed",
      appliedBy: "automatic",
      fromVersion: "h-ba9876543210",
      setSha256: "a".repeat(64),
      phaseMs: SUMMARY.phasesMs,
      totalMs: 1300,
      eventLoopMaxMs: 310,
      eventLoopP99Ms: 25,
    });
    expect(init.signal).toBeInstanceOf(AbortSignal);
  });

  it("sends nothing with no control plane, a plain-http one, or no pod-signed credential", async () => {
    h.base = null;
    expect(await reportRendererBundleOutcome(REPORT)).toBe("skipped");
    h.base = "http://cp.example.com";
    expect(await reportRendererBundleOutcome(REPORT)).toBe("skipped");
    h.base = "https://cp.test";
    h.auth = null;
    expect(await reportRendererBundleOutcome(REPORT)).toBe("skipped");
    h.auth = { via: "internal-key", headers: { "X-Internal-Key": "k" } };
    expect(await reportRendererBundleOutcome(REPORT)).toBe("skipped");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("never rejects: a 404 (a CP without the route), a 500, a network error, a credential error resolve failed", async () => {
    fetchMock.mockResolvedValueOnce(new Response("{}", { status: 404 }));
    expect(await reportRendererBundleOutcome(REPORT)).toBe("failed");
    fetchMock.mockResolvedValueOnce(new Response("{}", { status: 500 }));
    expect(await reportRendererBundleOutcome(REPORT)).toBe("failed");
    fetchMock.mockRejectedValueOnce(new Error("socket hang up"));
    expect(await reportRendererBundleOutcome(REPORT)).toBe("failed");
    h.authThrows = true;
    expect(await reportRendererBundleOutcome(REPORT)).toBe("failed");
  });

  it("a failed install without timings sends its phase and reason only", () => {
    expect(
      rendererBundleOutcomeBody({
        slug: "synap-renderers",
        version: "h-0123456789ab",
        phase: "install_failed",
        reasonCode: "renderer_bundle_requires_unmet",
        appliedBy: "person",
        summary: null,
      })
    ).toEqual({
      phase: "install_failed",
      appliedBy: "person",
      reasonCode: "renderer_bundle_requires_unmet",
    });
  });
});

describe("what a failed install tells Synap (its ticket, founder 3 Dec 2026)", () => {
  it("sends the pod's build sha (as /health reports it) and the pod's own sentence", async () => {
    vi.stubEnv("SYNAP_GIT_SHA", "0123456789ABCDEF0123456789abcdef01234567");
    await reportRendererBundleOutcome({
      ...REPORT,
      phase: "install_failed",
      reasonCode: "MARKET_OFFICIAL_UNVERIFIED",
      message: "The control plane served synap-renderers at h-1, not h-2.",
      summary: null,
    });
    const [, init] = fetchMock.mock.calls[0]! as [string, RequestInit];
    expect(JSON.parse(init.body as string)).toMatchObject({
      phase: "install_failed",
      reasonCode: "MARKET_OFFICIAL_UNVERIFIED",
      message: "The control plane served synap-renderers at h-1, not h-2.",
      podBuildSha: "0123456789abcdef0123456789abcdef01234567",
    });
  });

  it.each([["unknown"], [""], ["not a sha"]])(
    "a build that is not a sha (%j) is not sent",
    (sha) => {
      vi.stubEnv("SYNAP_GIT_SHA", sha);
      expect(rendererBundleOutcomeBody(REPORT)).not.toHaveProperty(
        "podBuildSha"
      );
    }
  );

  it("the sentence is the pod's own (a TRPCError), capped; a library's or the database's text is never sent", () => {
    expect(
      rendererBundleFailureMessage(
        new TRPCError({
          code: "PRECONDITION_FAILED",
          message: "  This version drops Card\n from the kit.  ",
        })
      )
    ).toBe("This version drops Card from the kit.");
    const long = rendererBundleFailureMessage(
      new TRPCError({ code: "BAD_REQUEST", message: "x".repeat(1000) })
    )!;
    expect(long.length).toBe(300);
    expect(
      rendererBundleFailureMessage(
        new Error(
          "duplicate key value violates unique constraint (email)=(a@b.c)"
        )
      )
    ).toBeUndefined();
    expect(rendererBundleFailureMessage("oops")).toBeUndefined();
    expect(rendererBundleFailureMessage(null)).toBeUndefined();
  });
});

describe("rendererBundleReasonCode", () => {
  it("is the cause's reasonCode, else its code, else the error's code, else failed; never a message", () => {
    expect(
      rendererBundleReasonCode({
        cause: { reasonCode: "renderer_bundle_kit_removed" },
      })
    ).toBe("renderer_bundle_kit_removed");
    expect(
      rendererBundleReasonCode({
        code: "PRECONDITION_FAILED",
        cause: { code: "MARKET_OFFICIAL_UNVERIFIED" },
      })
    ).toBe("MARKET_OFFICIAL_UNVERIFIED");
    expect(rendererBundleReasonCode({ code: "INTERNAL_SERVER_ERROR" })).toBe(
      "INTERNAL_SERVER_ERROR"
    );
    expect(rendererBundleReasonCode(new Error("disk full at /var/lib"))).toBe(
      "failed"
    );
    expect(
      rendererBundleReasonCode({
        cause: { reasonCode: "a message with spaces" },
      })
    ).toBe("failed");
    expect(rendererBundleReasonCode(null)).toBe("failed");
  });
});
