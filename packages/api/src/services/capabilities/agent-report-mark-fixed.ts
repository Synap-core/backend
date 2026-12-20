/**
 * `agent_report.mark_fixed`: the operator's pod closes ONE AI report on its
 * Control Plane by naming the merged backend PR that fixed it (CP door
 * `POST /pods/:id/agent-reports/:reportId/fixed`, design 71d8f3ce).
 *
 * Everything the CP is told comes from the pod's own records, never from the
 * caller: the report id is the finding's `properties.cpTicketId` (the CP's
 * report event put it there), and the PR must already be recorded, by its
 * `ref.url`, on an output of a session working that finding. Each check fails
 * closed with a sentence that says what is missing. A CP answer other than
 * 200 with the expected body is a refusal, never a success.
 *
 * Who may run it (agent never; pod admin only) is checked by the verb's
 * handler in `builtin-verbs.ts`, the way `http.allow_host` does.
 */
import { controlPlaneBaseUrl } from "@synap-core/core/control-plane-url";
import { parsePullRequestRef } from "@synap-core/types";
import {
  and,
  db,
  eq,
  isNull,
  podCpAuthHeaders,
  readPodEnrollment,
} from "@synap/database";
import { entities, focusSessions, profiles } from "@synap/database/schema";

import { isSecureControlPlane } from "../renderers/control-plane-transport.js";
import { VerbRefusal } from "./verb-refusal.js";

/** The one repo whose PRs close a report (the CP's FIXES_REPORT_REPO). */
export const FIXES_REPORT_REPO = "Synap-core/backend";
const CP_TIMEOUT_MS = 15_000;
/** The most of the CP's own error text a refusal repeats. */
const CP_ERROR_MAX = 200;
/**
 * A report id is a FULL lowercase UUID, nothing else: it is put in the CP's
 * URL path (encodeURIComponent leaves `..` alone), and the CP also accepts a
 * unique PREFIX, which could match a report nobody meant.
 */
const REPORT_ID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export interface MarkAgentReportFixedResult {
  status: "fixed";
  reportId: string;
  pr: number;
  url: string | null;
  mergedAt: string | null;
  /** Reports moved to resolved by this call. */
  resolved: string[];
  /** Reports already resolved or closed: they got the reply only. */
  repliedOnly: string[];
}

/** The PRs recorded (by `ref.url`) on a session's live outputs. */
function recordedPullRequests(outputs: unknown) {
  if (!Array.isArray(outputs)) return [];
  return outputs.flatMap((slot) => {
    if (!slot || typeof slot !== "object") return [];
    const s = slot as { retiredAt?: unknown; ref?: unknown };
    if (s.retiredAt != null) return [];
    const url =
      s.ref && typeof s.ref === "object"
        ? (s.ref as { url?: unknown }).url
        : undefined;
    if (typeof url !== "string") return [];
    const pr = parsePullRequestRef(url);
    return pr ? [pr] : [];
  });
}

export async function markAgentReportFixed(input: {
  findingId: string;
  pr: number;
}): Promise<MarkAgentReportFixedResult> {
  // (3) The finding, and the report id its own record carries.
  const [finding] = await db
    .select({
      id: entities.id,
      properties: entities.properties,
      kind: profiles.slug,
    })
    .from(entities)
    .leftJoin(profiles, eq(profiles.id, entities.profileId))
    .where(and(eq(entities.id, input.findingId), isNull(entities.deletedAt)))
    .limit(1);
  if (!finding) {
    throw new VerbRefusal(
      `No finding ${input.findingId} in this pod.`,
      "target_missing",
      "FINDING_NOT_FOUND"
    );
  }
  if (finding.kind !== "finding") {
    throw new VerbRefusal(
      `${input.findingId} is not a finding${finding.kind ? ` (it is a ${finding.kind})` : ""}: only a finding's AI report can be closed.`,
      "validation",
      "NOT_A_FINDING"
    );
  }
  const raw = (finding.properties as Record<string, unknown> | null)
    ?.cpTicketId;
  const cpTicketId = typeof raw === "string" ? raw : "";
  if (!cpTicketId) {
    throw new VerbRefusal(
      "This finding carries no Control Plane report id (cpTicketId): it did not come from an AI report, so there is no report to close.",
      "missing_field",
      "NO_REPORT_ID"
    );
  }
  if (!REPORT_ID_RE.test(cpTicketId)) {
    throw new VerbRefusal(
      "This finding's report id (cpTicketId) is not a full report id, so nothing was sent. Fix the finding's cpTicketId to the report's full id.",
      "validation",
      "BAD_REPORT_ID"
    );
  }

  // (4) The PR must be recorded on a session working this finding.
  const sessions = await db
    .select({ expectedOutputs: focusSessions.expectedOutputs })
    .from(focusSessions)
    .where(eq(focusSessions.subjectEntityId, input.findingId));
  const backendPrs = sessions
    .flatMap((s) => recordedPullRequests(s.expectedOutputs))
    .filter((p) => p.repo.toLowerCase() === FIXES_REPORT_REPO.toLowerCase());
  if (backendPrs.length === 0) {
    throw new VerbRefusal(
      `No ${FIXES_REPORT_REPO} PR is recorded on a session of this finding. Record the PR as an output (ref.url) on the session that works it (subject = this finding), then run this again.`,
      "missing_field",
      "PR_NOT_RECORDED"
    );
  }
  if (!backendPrs.some((p) => p.number === input.pr)) {
    const recorded = [...new Set(backendPrs.map((p) => p.number))]
      .sort((a, b) => a - b)
      .map((n) => `#${n}`)
      .join(", ");
    throw new VerbRefusal(
      `backend#${input.pr} is not the PR recorded for this finding (recorded: ${recorded}). Name a recorded PR, or record this one on the finding's session first.`,
      "validation",
      "PR_MISMATCH"
    );
  }

  // (5) The Control Plane, as this pod, with a pod-signed `reports` token.
  const base = controlPlaneBaseUrl();
  if (!base || !isSecureControlPlane(base)) {
    throw new VerbRefusal(
      "This pod has no secure Control Plane to close the report on.",
      "provider_setup",
      "NO_CONTROL_PLANE"
    );
  }
  let podId: string | null = null;
  let auth: Awaited<ReturnType<typeof podCpAuthHeaders>> = null;
  try {
    podId = readPodEnrollment()?.podId ?? null;
    auth = podId
      ? await podCpAuthHeaders({ purpose: "reports", controlPlaneUrl: base })
      : null;
  } catch {
    auth = null;
  }
  if (!podId || !auth || auth.via !== "pod-jwt") {
    throw new VerbRefusal(
      "This pod has no enrolled key, so its Control Plane will not accept it closing a report. Enroll it: `synap pod-key enroll`.",
      "provider_setup",
      "POD_NOT_ENROLLED"
    );
  }

  let res: Response;
  try {
    res = await fetch(
      `${base.replace(/\/$/, "")}/pods/${encodeURIComponent(podId)}/agent-reports/${encodeURIComponent(cpTicketId)}/fixed`,
      {
        method: "POST",
        headers: { ...auth.headers, "content-type": "application/json" },
        body: JSON.stringify({ pr: input.pr }),
        // A redirect would carry the pod-signed token elsewhere.
        redirect: "error",
        signal: AbortSignal.timeout(CP_TIMEOUT_MS),
      }
    );
  } catch {
    throw new VerbRefusal(
      "The Control Plane did not answer in time: the report MAY or may not have been closed (it can finish after we stopped waiting). Check the report on the Control Plane before running this again.",
      "transient",
      "CP_UNREACHABLE"
    );
  }
  const body = (await res.json().catch(() => null)) as Record<
    string,
    unknown
  > | null;
  const cpCode = typeof body?.code === "string" ? body.code : undefined;
  const cpSays =
    typeof body?.error === "string"
      ? ` The Control Plane says: ${body.error.slice(0, CP_ERROR_MAX)}`
      : "";

  if (!res.ok) {
    if (res.status === 401 || res.status === 403) {
      throw new VerbRefusal(
        cpCode === "NOT_OPERATOR_POD"
          ? `Only the operator's pod may close a report this way, and the Control Plane does not name this pod as the operator.${cpSays}`
          : `The Control Plane refused this pod (${res.status}${cpCode ? ` ${cpCode}` : ""}); the report was not closed.${cpSays}`,
        "permission",
        cpCode ?? `CP_${res.status}`
      );
    }
    if (res.status === 404) {
      throw new VerbRefusal(
        `The Control Plane has no AI report ${cpTicketId}; the finding's cpTicketId may be stale. Nothing was closed.${cpSays}`,
        "target_missing",
        cpCode ?? "REPORT_NOT_FOUND"
      );
    }
    if (res.status === 422) {
      throw new VerbRefusal(
        cpCode === "PR_NOT_FOUND"
          ? `backend#${input.pr} does not exist on GitHub. Check the number.${cpSays}`
          : `backend#${input.pr} is not merged into main yet: run this again once it has landed.${cpSays}`,
        "validation",
        cpCode ?? "PR_NOT_MERGED"
      );
    }
    if (res.status === 502) {
      throw new VerbRefusal(
        `The Control Plane could not read GitHub, so nothing was written. Retry later.${cpSays}`,
        "transient",
        cpCode ?? "GITHUB_READ_FAILED"
      );
    }
    throw new VerbRefusal(
      `The Control Plane answered ${res.status}; the report was not closed.${cpSays}`,
      "provider",
      cpCode ?? `CP_${res.status}`
    );
  }

  const strings = (v: unknown): string[] | null =>
    Array.isArray(v) && v.every((x) => typeof x === "string")
      ? (v as string[])
      : null;
  const resolved = strings(body?.resolved);
  const repliedOnly = strings(body?.repliedOnly);
  if (!body || !resolved || !repliedOnly || body.pr !== input.pr) {
    throw new VerbRefusal(
      "The Control Plane's answer did not say which reports it closed, so this is not counted as done. Check the report on the Control Plane.",
      "provider",
      "CP_BAD_ANSWER"
    );
  }
  return {
    status: "fixed",
    reportId: typeof body.reportId === "string" ? body.reportId : cpTicketId,
    pr: input.pr,
    url: typeof body.url === "string" ? body.url : null,
    mergedAt: typeof body.mergedAt === "string" ? body.mergedAt : null,
    resolved,
    repliedOnly,
  };
}
