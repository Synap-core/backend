/**
 * The pod REPORTS each official renderer-bundle install attempt to its
 * control plane (plan fcd104ef §4.E): `POST /internal/renderer-bundles/
 * :slug/:version/outcome` under the same pod-signed `renderers` purpose as
 * the fetch. So Synap sees a version failing across pods (and, later, stops
 * or rolls it back by retiring it).
 *
 * Numbers and codes only, never user data: the phase, the pod's machine
 * reason, who applied it, the phase timings of `install-timing.ts`, the set
 * the pod holds, the pod's build sha. The one text is a failed install's
 * `message`: the sentence the POD wrote for it (a TRPCError's message),
 * never a library's or the database's text, which could quote data. A
 * failed install files ONE ticket with Synap on the control plane (founder,
 * 3 Dec 2026: control-plane-api `lib/renderer-install-tickets.ts`).
 *
 * FAIL-SAFE. This never throws and is never awaited by the install: a CP
 * that is down, slow, refuses (a control plane without the route answers
 * 404) or a pod with no pod-signed credential only costs a debug log line.
 * The install's own outcome never depends on it.
 */
import { TRPCError } from "@trpc/server";
import { createLogger } from "@synap-core/core";
import { podCpAuthHeaders } from "@synap/database";
import { controlPlaneBaseUrl } from "@synap-core/core/control-plane-url";
import { isSecureControlPlane } from "./control-plane-transport.js";
import type { RendererInstallSummary } from "./install-timing.js";

const logger = createLogger({ module: "renderer-bundle-outcome" });

/** A report is small and optional: give up quickly. */
const REPORT_TIMEOUT_MS = 5_000;

/** What the CP accepts as a reason code; anything else is sent as `failed`. */
const REASON_CODE = /^[A-Za-z0-9_.:-]{1,64}$/;

/** What the CP accepts as the pod's build (`/health` buildSha); else not sent. */
const BUILD_SHA = /^[0-9a-f]{7,64}$/;

/** The longest failure sentence sent (the CP refuses more than 500). */
const MESSAGE_MAX = 300;

export interface RendererBundleOutcomeReport {
  slug: string;
  /** The version the pod received (the install's target). */
  version: string;
  phase: "installed" | "install_failed";
  /** The machine reason of a failed install (`rendererBundleReasonCode`). */
  reasonCode?: string;
  /** A failed install's own sentence (`rendererBundleFailureMessage`). */
  message?: string;
  appliedBy: "person" | "automatic";
  /** The version installed before this attempt. */
  fromVersion?: string | null;
  /** The pod's host-module set after a landed install. */
  setSha256?: string;
  summary: RendererInstallSummary | null;
}

/**
 * The machine reason of a failed install: the cause's `reasonCode`, else its
 * `code` (e.g. MARKET_OFFICIAL_UNVERIFIED), else the error's own code, else
 * `failed`. Never a message.
 */
export function rendererBundleReasonCode(err: unknown): string {
  const e = err as {
    cause?: { reasonCode?: unknown; code?: unknown };
    code?: unknown;
  } | null;
  for (const candidate of [e?.cause?.reasonCode, e?.cause?.code, e?.code]) {
    if (typeof candidate === "string" && REASON_CODE.test(candidate)) {
      return candidate;
    }
  }
  return "failed";
}

/**
 * The sentence the pod wrote for a failed install: a TRPCError's message,
 * trimmed to MESSAGE_MAX. Any other error (the database's, a library's) is
 * not the pod's text and may quote data: nothing is sent.
 */
export function rendererBundleFailureMessage(err: unknown): string | undefined {
  if (!(err instanceof TRPCError)) return undefined;
  const text = err.message.replace(/\s+/g, " ").trim();
  if (!text) return undefined;
  return text.length > MESSAGE_MAX
    ? `${text.slice(0, MESSAGE_MAX - 1)}…`
    : text;
}

/** This pod's build (what `/health` reports as `buildSha`), when it is one. */
function podBuildSha(): string | undefined {
  const sha = process.env.SYNAP_GIT_SHA?.trim().toLowerCase();
  return sha && BUILD_SHA.test(sha) ? sha : undefined;
}

/** The body the CP stores (routes/internal.ts `rendererBundleOutcomeSchema`). */
export function rendererBundleOutcomeBody(
  report: RendererBundleOutcomeReport
): Record<string, unknown> {
  const s = report.summary;
  const build = podBuildSha();
  return {
    phase: report.phase,
    appliedBy: report.appliedBy,
    ...(report.reasonCode ? { reasonCode: report.reasonCode } : {}),
    ...(report.message ? { message: report.message } : {}),
    ...(build ? { podBuildSha: build } : {}),
    ...(report.fromVersion !== undefined
      ? { fromVersion: report.fromVersion }
      : {}),
    ...(report.setSha256 ? { setSha256: report.setSha256 } : {}),
    ...(s
      ? {
          phaseMs: s.phasesMs,
          totalMs: s.totalMs,
          eventLoopMaxMs: s.eventLoopMaxDelayMs,
          eventLoopP99Ms: s.eventLoopP99DelayMs,
        }
      : {}),
  };
}

/**
 * Send one report. Resolves `sent`, `skipped` (no CP, plain http, no
 * pod-signed credential) or `failed` (any error or non-2xx answer); never
 * rejects.
 */
export async function reportRendererBundleOutcome(
  report: RendererBundleOutcomeReport
): Promise<"sent" | "skipped" | "failed"> {
  try {
    const base = controlPlaneBaseUrl();
    if (!base || !isSecureControlPlane(base)) return "skipped";
    const auth = await podCpAuthHeaders({
      purpose: "renderers",
      legacy: "internal-key",
      controlPlaneUrl: base,
    });
    if (!auth || auth.via !== "pod-jwt") return "skipped";
    const res = await fetch(
      `${base.replace(/\/$/, "")}/internal/renderer-bundles/${encodeURIComponent(
        report.slug
      )}/${encodeURIComponent(report.version)}/outcome`,
      {
        method: "POST",
        headers: { ...auth.headers, "Content-Type": "application/json" },
        body: JSON.stringify(rendererBundleOutcomeBody(report)),
        signal: AbortSignal.timeout(REPORT_TIMEOUT_MS),
      }
    );
    if (!res.ok) {
      logger.debug(
        { slug: report.slug, version: report.version, status: res.status },
        "The control plane did not record the renderer bundle install outcome"
      );
      return "failed";
    }
    return "sent";
  } catch (err) {
    logger.debug(
      { err, slug: report.slug, version: report.version },
      "Could not report the renderer bundle install outcome"
    );
    return "failed";
  }
}
